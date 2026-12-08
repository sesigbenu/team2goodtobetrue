
const { app } = require("@azure/functions");
const { callAutomation } = require("../automation");

app.http("automationHealth", {
    methods: ["GET"],
    route: "automation/health",
    authLevel: "function",

    handler: async (request, context) => {
        try {
            const result = await callAutomation("health");

            return {
                status: 200,
                jsonBody: result
            };

        } catch (error) {
            context.error("Automation connection failed.");

            return {
                status: 502,
                jsonBody: {
                    success: false,
                    message: "Automation service unavailable."
                }
            };
        }
    }
});
