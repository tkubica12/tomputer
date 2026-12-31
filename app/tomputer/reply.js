// Responses and Realtime can carry a complete-looking call alongside a
// failure. Never spend the bound screen on a partial or contradictory reply.
function completed({ response, error }) {
  if (
    response?.status !== "completed" ||
    error != null ||
    response.error != null ||
    response.status_details != null ||
    response.incomplete_details != null ||
    !Array.isArray(response.output)
  )
    return false;
  const calls = response.output.some((item) => item?.type === "function_call");
  return response.output.every(
    (item) =>
      typeof item?.type === "string" &&
      item.type !== "error" &&
      (item.status == null || item.status === "completed") &&
      item.error == null &&
      (!calls ||
        (item.type !== "refusal" &&
          !(
            Array.isArray(item.content) &&
            item.content.some(
              (part) => part?.type === "refusal" || part?.type === "error",
            )
          ))),
  );
}

module.exports = { completed };
