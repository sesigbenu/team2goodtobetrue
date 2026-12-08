const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

const BACKEND = "http://127.0.0.1:7072";

const secret =
    require("../local.settings.json")
        .Values.PROXY_SIGNING_SECRET;

assert.ok(secret, "Missing local signing secret");

function signedHeaders({
    path = "/api/rooms",
    method = "GET",
    body = "",
    userId = "0",
    timestamp = String(Date.now()),
    nonce = crypto.randomUUID()
} = {}) {
    const bodyHash = crypto
        .createHash("sha256")
        .update(body)
        .digest("hex");

    const canonical = [
        "v1",
        method,
        path,
        userId,
        timestamp,
        nonce,
        bodyHash
    ].join("\n");

    const signature = crypto
        .createHmac("sha256", secret)
        .update(canonical)
        .digest("hex");

    return {
        "x-proxy-user-id": userId,
        "x-proxy-timestamp": timestamp,
        "x-proxy-nonce": nonce,
        "x-proxy-signature": signature
    };
}

async function request(path, headers) {
    const response = await fetch(BACKEND + path, {
        headers,
        redirect: "error",
        signal: AbortSignal.timeout(15000)
    });

    return {
        status: response.status,
        data: await response.json()
    };
}

test("Valid signature reaches room validation", async () => {
    const result = await request(
        "/api/rooms",
        signedHeaders()
    );

    assert.equal(result.status, 400);
    assert.equal(
        result.data.error,
        "Start and end times are required."
    );
});

test("Invalid signature is rejected", async () => {
    const headers = signedHeaders();

    headers["x-proxy-signature"] = "0".repeat(64);

    const result = await request(
        "/api/rooms",
        headers
    );

    assert.equal(result.status, 401);
});

test("Expired timestamp is rejected", async () => {
    const headers = signedHeaders({
        timestamp: String(Date.now() - 120000)
    });

    const result = await request(
        "/api/rooms",
        headers
    );

    assert.equal(result.status, 401);
});

test("Future timestamp is rejected", async () => {
    const headers = signedHeaders({
        timestamp: String(Date.now() + 120000)
    });

    const result = await request(
        "/api/rooms",
        headers
    );

    assert.equal(result.status, 401);
});

test("Replayed request is rejected", async () => {
    const headers = signedHeaders();

    const first = await request(
        "/api/rooms",
        headers
    );

    assert.equal(first.status, 400);

    const second = await request(
        "/api/rooms",
        headers
    );

    assert.equal(second.status, 401);
});

test("Modified query parameters are rejected", async () => {
    const headers = signedHeaders({
        path: "/api/rooms?capacity=2"
    });

    const result = await request(
        "/api/rooms?capacity=4",
        headers
    );

    assert.equal(result.status, 401);
});

test("Modified user identity is rejected", async () => {
    const headers = signedHeaders();

    headers["x-proxy-user-id"] = "1";

    const result = await request(
        "/api/rooms",
        headers
    );

    assert.equal(result.status, 401);
});

test("Valid signed POST reaches input validation", async () => {
    const path = "/api/holds";
    const body = "{}";

    const headers = signedHeaders({
        path,
        method: "POST",
        body,
        userId: "1"
    });

    const response = await fetch(BACKEND + path, {
        method: "POST",
        headers: {
            ...headers,
            "content-type": "application/json"
        },
        body,
        signal: AbortSignal.timeout(15000)
    });

    await response.text();
    assert.equal(response.status, 400);
});

test("Modified POST body is rejected", async () => {
    const path = "/api/holds";

    const headers = signedHeaders({
        path,
        method: "POST",
        body: "{}",
        userId: "1"
    });

    const response = await fetch(BACKEND + path, {
        method: "POST",
        headers: {
            ...headers,
            "content-type": "application/json"
        },
        body: '{"room_id":0}',
        signal: AbortSignal.timeout(15000)
    });

    await response.text();
    assert.equal(response.status, 401);
});

test("Signed anonymous user cannot access reservations", async () => {
    const path = "/api/me/reservations";

    const result = await request(
        path,
        signedHeaders({ path, userId: "0" })
    );

    assert.equal(result.status, 401);
});

test("Authenticated user reaches reservation history", async () => {
    const path = "/api/me/reservations";

    const result = await request(
        path,
        signedHeaders({ path, userId: "1" })
    );

    assert.equal(result.status, 200);
});
