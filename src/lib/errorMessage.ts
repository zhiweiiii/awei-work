export function errorMessage(error: unknown, fallback = "未知错误"): string {
  if (typeof error === "string") return error;
  if (error && typeof error === "object" && "message" in error) {
    const { message } = error;
    if (typeof message === "string") return message;
  }
  return fallback;
}
