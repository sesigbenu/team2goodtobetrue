const crypto = require("node:crypto");
const { sql, getPool } = require("./sql");

const MAX_CLOCK_SKEW = 60 * 1000;

async function verifyProxyRequest(request) {
    const secret = process.env.PROXY_SIGNING_SECRET;

    if (!secret) {
        throw new Error("Proxy signing secret is missing.");
    }

    const userId = request.headers.get("x-proxy-user-id");
    const timestamp = request.headers.get("x-proxy-timestamp");
    const nonce = request.headers.get("x-proxy-nonce");
    const signature = request.headers.get("x-proxy-signature");

    if (!userId || !timestamp || !nonce || !signature) {
        return null;
    }

    if (!/^(0|[1-9][0-9]{0,9})$/.test(userId)) {
        return null;
    }

    const numericUserId = Number(userId);

    if (
        !Number.isSafeInteger(numericUserId) ||
        numericUserId > 2147483647
    ) {
        return null;
    }

    if (!/^[0-9]{13}$/.test(timestamp)) {
        return null;
    }

    const requestTime = Number(timestamp);

    if (
        Math.abs(Date.now() - requestTime) >
        MAX_CLOCK_SKEW
    ) {
        return null;
    }

    if (
        !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(nonce)
    ) {
        return null;
    }

    if (!/^[0-9a-f]{64}$/.test(signature)) {
        return null;
    }

    const method = request.method.toUpperCase();
    const url = new URL(request.url);

    const body = Buffer.from(
        await request.clone().arrayBuffer()
    );

    if (body.length > 32 * 1024) {
        return null;
    }

    const bodyHash = crypto
        .createHash("sha256")
        .update(body)
        .digest("hex");

    const canonical = [
        "v1",
        method,
        url.pathname + url.search,
        userId,
        timestamp,
        nonce,
        bodyHash
    ].join("\n");

    const expectedSignature = crypto
        .createHmac("sha256", secret)
        .update(canonical)
        .digest();

    const receivedSignature = Buffer.from(
        signature,
        "hex"
    );

    if (!crypto.timingSafeEqual(
        expectedSignature,
        receivedSignature
    )) {
        return null;
    }

    const pool = await getPool();

    try {
        await pool.request()
            .input("nonce", sql.UniqueIdentifier, nonce)
            .query(`
                INSERT INTO dbo.proxy_nonces
                    (nonce, expires_at)
                VALUES
                    (
                        @nonce,
                        DATEADD(MINUTE, 5, SYSUTCDATETIME())
                    );
            `);

    } catch (error) {
        if ([2601, 2627].includes(error.number)) {
            return null;
        }

        throw error;
    }

    return {
        userId: numericUserId
    };
}

async function getCurrentUser(request) {
    const verified = await verifyProxyRequest(request);

    if (!verified || verified.userId === 0) {
        return null;
    }

    const pool = await getPool();

    const result = await pool.request()
        .input("userId", sql.Int, verified.userId)
        .query(`
            SELECT id, email, name, role
            FROM dbo.users
            WHERE id = @userId
              AND github_id IS NOT NULL;
        `);

    return result.recordset[0] || null;
}

async function cleanupExpiredNonces() {
    const pool = await getPool();

    const result = await pool.request().query(`
        DELETE FROM dbo.proxy_nonces
        WHERE expires_at <= SYSUTCDATETIME();
    `);

    return result.rowsAffected[0];
}

module.exports = {
    verifyProxyRequest,
    getCurrentUser,
    cleanupExpiredNonces
};
