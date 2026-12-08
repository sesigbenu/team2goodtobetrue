const { app } = require("@azure/functions");
const { cleanupExpiredNonces } = require("../auth");

app.timer("nonceCleanup", {
    schedule: "0 */5 * * * *",
    runOnStartup: false,
    useMonitor: true,

    handler: async (timer, context) => {
        try {
            const deleted = await cleanupExpiredNonces();

            context.log(
                "Expired proxy nonces deleted:",
                deleted
            );

        } catch (error) {
            context.error(
                "Proxy nonce cleanup failed:",
                error.name
            );

            throw error;
        }
    }
});
