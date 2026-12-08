
async function callAutomation(endpoint, data) {
    const baseUrl = process.env.AUTOMATION_API_URL;
    const apiKey = process.env.AUTOMATION_API_KEY;

    if (!baseUrl || !apiKey) {
        throw new Error("Automation configuration is missing.");
    }

    const response = await fetch(
        `${baseUrl.replace(/\/+$/, "")}/api/${endpoint}`,
        {
            method: data === undefined ? "GET" : "POST",
            headers: {
                "Content-Type": "application/json",
                "x-functions-key": apiKey
            },
            body: data === undefined
                ? undefined
                : JSON.stringify(data),
            signal: AbortSignal.timeout(120000)
        }
    );

    if (!response.ok) {
        throw new Error(
            `Automation service returned HTTP ${response.status}`
        );
    }

    return await response.json();
}

module.exports = { callAutomation };
