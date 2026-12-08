const sql = require("mssql");

let poolPromise;

async function getPool() {
    if (!poolPromise) {
        const config = {
            server: process.env.SQL_SERVER,
            database: process.env.SQL_DATABASE,
            user: process.env.SQL_USER,
            password: process.env.SQL_PASSWORD,
            port: 1433,
            options: {
                encrypt: true,
                trustServerCertificate: false,
                useUTC: true
            },
            pool: {
                max: 10,
                min: 0,
                idleTimeoutMillis: 30000
            },
            connectionTimeout: 30000,
            requestTimeout: 30000
        };

        if (!config.server || !config.database ||
            !config.user || !config.password) {
            throw new Error("SQL configuration is missing.");
        }

        poolPromise = new sql.ConnectionPool(config)
            .connect()
            .catch(error => {
                poolPromise = undefined;
                throw error;
            });
    }

    return poolPromise;
}

module.exports = { sql, getPool };
