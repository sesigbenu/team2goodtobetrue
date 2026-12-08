const express = require("express");
const crypto = require("node:crypto");

function createProxy() {
    const router = express.Router();

    const backendUrl = new URL(
        process.env.BACKEND_API_URL
    );

    const signingSecret =
        process.env.PROXY_SIGNING_SECRET;

    const apiKey =
        process.env.BACKEND_API_KEY;

    const isProduction =
        process.env.NODE_ENV === "production";

    if (!signingSecret || !apiKey) {
        throw new Error("Missing proxy configuration.");
    }

    const localBackend =
        backendUrl.protocol === "http:" &&
        backendUrl.hostname === "127.0.0.1" &&
        !isProduction;

    if (
        backendUrl.protocol !== "https:" &&
        !localBackend
    ) {
        throw new Error("Invalid backend protocol.");
    }

    if (
        backendUrl.username ||
        backendUrl.password ||
        backendUrl.search ||
        backendUrl.hash ||
        backendUrl.pathname.replace(/\/+$/, "") !== "/api"
    ) {
        throw new Error("Invalid backend URL.");
    }

    const expectedOrigin = isProduction
        ? new URL(process.env.GITHUB_CALLBACK_URL).origin
        : "http://localhost:" + (process.env.PORT || 8080);

    function requireLogin(req, res, next) {
        if (!req.isAuthenticated() || !req.user?.id) {
            return res.status(401).json({
                error: "Authentication required."
            });
        }

        next();
    }

    function requireSameOrigin(req, res, next) {
        if (req.get("origin") !== expectedOrigin) {
            return res.status(403).json({
                error: "Invalid request origin."
            });
        }

        next();
    }

    function forward(route, timeout = 30000) {
        return async (req, res) => {
            try {
                const path = typeof route === "function"
                    ? route(req)
                    : route;

                if (!path) {
                    return res.status(400).json({
                        error: "Invalid reservation ID."
                    });
                }

                const target = new URL(
                    backendUrl.origin + "/api/" + path
                );

                if (path === "rooms") {
                    const query = new URL(
                        req.originalUrl,
                        "http://localhost"
                    ).searchParams;

                    for (const key of [
                        "start",
                        "end",
                        "capacity",
                        "building"
                    ]) {
                        if (query.has(key)) {
                            target.searchParams.set(
                                key,
                                query.get(key)
                            );
                        }
                    }
                }

                const method = req.method.toUpperCase();

                const body = method === "POST"
                    ? JSON.stringify(req.body ?? {})
                    : "";

                const userId = req.isAuthenticated()
                    ? String(req.user.id)
                    : "0";

                const timestamp = String(Date.now());

                const nonce = crypto.randomUUID();

                const bodyHash = crypto
                    .createHash("sha256")
                    .update(body)
                    .digest("hex");

                const canonical = [
                    "v1",
                    method,
                    target.pathname + target.search,
                    userId,
                    timestamp,
                    nonce,
                    bodyHash
                ].join("\n");

                const signature = crypto
                    .createHmac("sha256", signingSecret)
                    .update(canonical)
                    .digest("hex");

                const headers = {
                    "accept": "application/json",
                    "x-proxy-user-id": userId,
                    "x-proxy-timestamp": timestamp,
                    "x-proxy-nonce": nonce,
                    "x-proxy-signature": signature
                };

                if (!localBackend) {
                    headers["x-functions-key"] = apiKey;
                }

                if (method === "POST") {
                    headers["content-type"] =
                        "application/json";
                }

                const response = await fetch(target, {
                    method,
                    headers,
                    ...(method === "POST" ? { body } : {}),
                    redirect: "error",
                    signal: AbortSignal.timeout(timeout)
                });

                const content = await response.text();

                let data;

                try {
                    data = JSON.parse(content);
                } catch {
                    return res.status(502).json({
                        error: "Invalid backend response."
                    });
                }

                res.set("Cache-Control", "no-store");

                return res.status(response.status).json(data);

            } catch (error) {
                console.error(
                    "Proxy request failed:",
                    error.name
                );

                return res.status(
                    error.name === "TimeoutError" ? 504 : 502
                ).json({
                    error: "Backend service unavailable."
                });
            }
        };
    }

    function reservationPath(req, action) {
        const id = Number(req.params.id);

        if (
            !Number.isInteger(id) ||
            id <= 0 ||
            id > 2147483647
        ) {
            return null;
        }

        return "reservations/" + id + "/" + action;
    }

    router.get(
        "/rooms",
        forward("rooms", 120000)
    );

    router.post(
        "/holds",
        requireLogin,
        requireSameOrigin,
        forward("holds")
    );

    router.post(
        "/reservations/:id/confirm",
        requireLogin,
        requireSameOrigin,
        forward(
            req => reservationPath(req, "confirm"),
            180000
        )
    );

    router.post(
        "/reservations/:id/cancel",
        requireLogin,
        requireSameOrigin,
        forward(
            req => reservationPath(req, "cancel")
        )
    );

    router.get(
        "/me/reservations",
        requireLogin,
        forward("me/reservations")
    );

    router.use((req, res) => {
        res.status(404).json({
            error: "API route not found."
        });
    });

    return router;
}

module.exports = createProxy;
