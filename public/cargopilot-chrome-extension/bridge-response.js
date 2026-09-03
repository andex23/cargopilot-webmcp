export async function parseBridgeResponse(response, action) {
  let body;
  try {
    body = await response.text();
  } catch (cause) {
    const error = new Error(`${action}: CargoPilot could not read the local bridge response.`);
    error.code = "UNREADABLE_RESPONSE";
    error.cause = cause;
    throw error;
  }
  if (!body.trim()) {
    const error = new Error(`${action}: CargoPilot returned an empty ${response.status || "network"} response. Keep the local bridge running and try again.`);
    error.code = "EMPTY_RESPONSE";
    error.status = response.status;
    throw error;
  }
  let result;
  try {
    result = JSON.parse(body);
  } catch (cause) {
    const contentType = response.headers.get("content-type") || "unknown content type";
    const error = new Error(`${action}: CargoPilot returned a non-JSON ${response.status || "network"} response (${contentType}). Restart the local bridge and try again.`);
    error.code = "INVALID_JSON";
    error.status = response.status;
    error.cause = cause;
    throw error;
  }
  if (!response.ok || result?.ok === false) {
    const error = new Error(result?.summary || `${action} failed with HTTP ${response.status}.`);
    error.code = result?.code || "BRIDGE_ERROR";
    error.status = response.status;
    error.recovery = result?.recovery;
    throw error;
  }
  return result;
}

export function isTransientBridgeResponseError(error) {
  return error?.code === "EMPTY_RESPONSE" || error?.code === "UNREADABLE_RESPONSE" || error?.code === "INVALID_JSON";
}

export async function fetchBridgeJson(url, init, action, options = {}) {
  const attempts = options.retryTransient ? 2 : 1;
  let lastError;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return await parseBridgeResponse(await fetch(url, init), action);
    } catch (error) {
      lastError = error;
      if (!isTransientBridgeResponseError(error) || attempt + 1 >= attempts) throw error;
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
  }
  throw lastError;
}
