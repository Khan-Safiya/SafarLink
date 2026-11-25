// Central runtime config. Override via client/.env (see client/.env.example).
export const SERVER_URL: string =
  (import.meta.env.VITE_SERVER_URL as string | undefined)?.replace(/\/$/, "") || "http://localhost:5000";

export const CHATBOT_URL: string =
  (import.meta.env.VITE_CHATBOT_URL as string | undefined)?.replace(/\/$/, "") || "http://localhost:8000";
