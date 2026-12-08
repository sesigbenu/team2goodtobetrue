const { sql, getPool } = require("./sql");

async function getCurrentUser(request) {
    if (
        process.env.ALLOW_DEV_AUTH !== "1" ||
        process.env.AZURE_FUNCTIONS_ENVIRONMENT !== "Development"
    ) {
        return null;
    }

    const devUser = request.headers.get("x-dev-user");

    if (devUser !== "nesra-demo") {
        return null;
    }

    const pool = await getPool();

    const result = await pool.request()
        .input(
            "email",
            sql.NVarChar(255),
            "demo@example.invalid"
        )
        .query(`
            SELECT id, email, name, role
            FROM dbo.users
            WHERE email = @email;
        `);

    return result.recordset[0] || null;
}

module.exports = { getCurrentUser };
