const { test } = require("node:test");
const assert = require("node:assert/strict");

const BACKEND = "http://127.0.0.1:7072/api";
const FRONTEND = "http://127.0.0.1:8081/api";

async function expectStatus(url, expected, options = {}) {
    const response = await fetch(url, {
        ...options,
        signal: AbortSignal.timeout(15000)
    });

    await response.text();

    assert.equal(response.status, expected);
}

test("Backend rejects unsigned room requests", async () => {
    await expectStatus(`${BACKEND}/rooms`, 401);
});

test("Backend rejects unsigned reservation history", async () => {
    await expectStatus(`${BACKEND}/me/reservations`, 401);
});

test("Frontend accepts public room search requests", async () => {
    await expectStatus(`${FRONTEND}/rooms`, 400);
});

test("Frontend protects reservation history", async () => {
    await expectStatus(`${FRONTEND}/me/reservations`, 401);
});

test("Frontend protects reservation holds", async () => {
    await expectStatus(`${FRONTEND}/holds`, 401, {
        method: "POST",
        headers: {
            "content-type": "application/json"
        },
        body: "{}"
    });
});

test("Frontend protects reservation confirmation", async () => {
    await expectStatus(
        `${FRONTEND}/reservations/1/confirm`,
        401,
        { method: "POST" }
    );
});

test("Frontend protects reservation cancellation", async () => {
    await expectStatus(
        `${FRONTEND}/reservations/1/cancel`,
        401,
        { method: "POST" }
    );
});
