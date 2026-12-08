const express = require("express");
const session = require("express-session");
const passport = require("passport");
const GitHubStrategy = require("passport-github2").Strategy;
const helmet = require("helmet");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const SqlSessionStore = require("./sqlSessionStore");
const createProxy = require("./proxy");
const { sql, getPool } = require("./sql");

const app = express();

const PORT = process.env.PORT || 8080;
const isProduction = process.env.NODE_ENV === "production";
const SESSION_TTL = 24 * 60 * 60 * 1000;

const required = [
    "GITHUB_CLIENT_ID",
    "GITHUB_CLIENT_SECRET",
    "GITHUB_CALLBACK_URL",
    "SESSION_SECRET",
    "PROXY_SIGNING_SECRET",
    "BACKEND_API_KEY",
    "BACKEND_API_URL",
    "SQL_SERVER",
    "SQL_DATABASE",
    "SQL_USER",
    "SQL_PASSWORD"
];

for (const key of required) {
    if (!process.env[key]) {
        throw new Error("Missing environment variable: " + key);
    }
}

app.disable("x-powered-by");

if (isProduction) {
    app.set("trust proxy", 1);
}

app.use((req, res, next) => {
    res.locals.cspNonce = crypto.randomBytes(24).toString("base64");
    next();
});

app.use(helmet({
    contentSecurityPolicy: {
        directives: {
            defaultSrc: ["'self'"],
            scriptSrc: [
                "'self'",
                (req, res) => "'nonce-" + res.locals.cspNonce + "'"
            ],
            styleSrc: [
                "'self'",
                "'unsafe-inline'",
                "https://fonts.googleapis.com"
            ],
            fontSrc: [
                "'self'",
                "https://fonts.gstatic.com"
            ],
            connectSrc: ["'self'"],
            objectSrc: ["'none'"],
            frameAncestors: ["'none'"],
            upgradeInsecureRequests: isProduction ? [] : null
        }
    }
}));

app.use(express.json({ limit: "32kb" }));

const sessionStore = new SqlSessionStore({
    ttl: SESSION_TTL
});

const sessionCleanupTimer = setInterval(async () => {
    try {
        const result = await sessionStore.cleanupExpired();

        console.log(
            "Expired sessions deleted:",
            result.rowsAffected[0] || 0
        );
    } catch (error) {
        console.error(
            "Session cleanup failed:",
            error.name
        );
    }
}, 15 * 60 * 1000);

sessionCleanupTimer.unref();


app.use(session({
    name: "studyspace.sid",
    secret: process.env.SESSION_SECRET,
    store: sessionStore,
    resave: false,
    saveUninitialized: false,
    rolling: true,
    cookie: {
        httpOnly: true,
        secure: isProduction,
        sameSite: "lax",
        maxAge: SESSION_TTL,
        path: "/"
    }
}));

app.use(passport.initialize());
app.use(passport.session());

async function findUserByGitHubId(githubId) {
    const pool = await getPool();

    const result = await pool.request()
        .input("githubId", sql.BigInt, githubId)
        .query(`
            SELECT id, email, name, role, github_id
            FROM dbo.users
            WHERE github_id = @githubId;
        `);

    return result.recordset[0] || null;
}

async function findUserById(userId) {
    const pool = await getPool();

    const result = await pool.request()
        .input("userId", sql.Int, userId)
        .query(`
            SELECT id, email, name, role, github_id
            FROM dbo.users
            WHERE id = @userId
              AND github_id IS NOT NULL;
        `);

    return result.recordset[0] || null;
}

passport.use(new GitHubStrategy({
    clientID: process.env.GITHUB_CLIENT_ID,
    clientSecret: process.env.GITHUB_CLIENT_SECRET,
    callbackURL: process.env.GITHUB_CALLBACK_URL,
    state: true
}, async (accessToken, refreshToken, profile, done) => {
    try {
        const githubId = String(profile.id);

        if (!/^[0-9]+$/.test(githubId)) {
            return done(null, false);
        }

        const user = await findUserByGitHubId(githubId);

        if (!user) {
            return done(null, false);
        }

        return done(null, user);

    } catch (error) {
        return done(error);
    }
}));

passport.serializeUser((user, done) => {
    done(null, user.id);
});

passport.deserializeUser(async (id, done) => {
    try {
        const user = await findUserById(id);
        done(null, user || false);
    } catch (error) {
        done(error);
    }
});

app.get("/health", (req, res) => {
    res.json({
        status: "ok",
        service: "studyspace-frontend"
    });
});

app.get("/auth/github",
    passport.authenticate("github")
);

app.get("/auth/github/callback",
    passport.authenticate("github", {
        failureRedirect: "/?login=failed"
    }),
    (req, res) => {
        res.redirect("/");
    }
);

app.get("/auth/me", (req, res) => {
    res.set("Cache-Control", "no-store");

    if (!req.isAuthenticated()) {
        return res.status(401).json({
            authenticated: false
        });
    }

    res.json({
        authenticated: true,
        user: {
            id: req.user.id,
            name: req.user.name,
            role: req.user.role
        }
    });
});

app.post("/auth/logout", (req, res, next) => {
    const expectedOrigin = isProduction
        ? new URL(process.env.GITHUB_CALLBACK_URL).origin
        : "http://localhost:" + PORT;

    if (req.get("origin") !== expectedOrigin) {
        return res.status(403).json({
            error: "Invalid request origin."
        });
    }

    req.logout(error => {
        if (error) return next(error);

        req.session.destroy(error => {
            if (error) return next(error);

            res.clearCookie("studyspace.sid", {
                path: "/",
                httpOnly: true,
                secure: isProduction,
                sameSite: "lax"
            });

            res.json({ success: true });
        });
    });
});

app.use("/api", createProxy());

app.get("/config", (req, res) => {
    res.set("Cache-Control", "no-store");
    res.json({
        apiBase: "/api"
    });
});

app.get("/", (req, res, next) => {
    try {
        const html = fs.readFileSync(
            path.join(__dirname, "index.html"),
            "utf8"
        );

        const rendered = html.replace(
            /<script>/g,
            '<script nonce="' + res.locals.cspNonce + '">'
        );

        res.set("Cache-Control", "no-store");
        res.type("html").send(rendered);

    } catch (error) {
        next(error);
    }
});

app.use((req, res) => {
    res.status(404).json({
        error: "Route not found."
    });
});

app.use((error, req, res, next) => {
    console.error("Frontend request failed:", error.name);

    res.status(500).json({
        error: "Internal server error."
    });
});

async function start() {
    await getPool();

    const server = app.listen(
        PORT,
        isProduction ? "0.0.0.0" : "127.0.0.1"
    );

    server.once("listening", () => {
        console.log("Smart Study Space frontend started");
        console.log("Port:", PORT);
        console.log("Production mode:", isProduction);
        console.log("GitHub OAuth configured");
        console.log("Azure SQL session store ready");
        console.log("Secure API proxy registered");
        console.log("Backend URL:", process.env.BACKEND_API_URL);
    });

    server.once("error", error => {
        console.error("Server startup failed:", error.code);
        process.exit(1);
    });
}

start().catch(error => {
    console.error("Startup failed:", error.name);
    process.exitCode = 1;
});
