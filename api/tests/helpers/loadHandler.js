const assert = require("node:assert/strict");

function loadHandler(
    functionName,
    {
        user = null,
        query,
        automation
    } = {}
) {
    const handlers = new Map();
    const queries = [];
    const automationCalls = [];

    const paths = {
        azure: require.resolve("@azure/functions"),
        sql: require.resolve("../../src/sql"),
        auth: require.resolve("../../src/auth"),
        automation: require.resolve("../../src/automation"),
        handler: require.resolve(
            "../../src/functions/" + functionName
        )
    };

    const originals = new Map();

    for (const path of Object.values(paths)) {
        originals.set(path, require.cache[path]);
    }

    function replace(path, exports) {
        require.cache[path] = {
            id: path,
            filename: path,
            loaded: true,
            exports
        };
    }

    const sql = {
        Int: "Int",
        DateTime2: "DateTime2",
        NVarChar: length => `NVarChar(${length})`
    };

    const pool = {
        request() {
            const parameters = {};

            return {
                input(name, type, value) {
                    parameters[name] = value;
                    return this;
                },

                async query(statement) {
                    const entry = {
                        statement,
                        parameters: { ...parameters }
                    };

                    queries.push(entry);

                    assert.equal(
                        typeof query,
                        "function",
                        "Unexpected SQL query"
                    );

                    return query(entry);
                }
            };
        }
    };

    try {
        replace(paths.azure, {
            app: {
                http(name, options) {
                    handlers.set(name, options.handler);
                }
            }
        });

        replace(paths.sql, {
            sql,
            getPool: async () => pool
        });

        replace(paths.auth, {
            getCurrentUser: async () => user
        });

        replace(paths.automation, {
            callAutomation: async (...args) => {
                automationCalls.push(args);

                assert.equal(
                    typeof automation,
                    "function",
                    "Unexpected automation call"
                );

                return automation(...args);
            }
        });

        delete require.cache[paths.handler];

        require(paths.handler);

        const handler = handlers.get(functionName);

        assert.equal(
            typeof handler,
            "function",
            "Handler was not registered"
        );

        return {
            handler,
            queries,
            automationCalls
        };

    } finally {
        for (const [path, original] of originals) {
            if (original) {
                require.cache[path] = original;
            } else {
                delete require.cache[path];
            }
        }
    }
}

module.exports = { loadHandler };
