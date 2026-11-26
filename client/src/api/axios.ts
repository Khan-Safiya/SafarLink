import axios from 'axios';
import { SERVER_URL } from "../config";

const api = axios.create({
  baseURL: `${SERVER_URL}/api`,
});

type GetToken = () => Promise<string | null>;

/** Clerk's browser global: authenticates requests made before SyncUser has registered `getToken`. */
const clerkGlobalToken: GetToken = async () => {
  const clerk = (window as unknown as { Clerk?: { session?: { getToken: GetToken } | null } }).Clerk;
  return (await clerk?.session?.getToken()) ?? null;
};

let serverGetToken: GetToken = clerkGlobalToken;

api.interceptors.request.use(async (config) => {
  const token = await serverGetToken();
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

/** Use this Clerk `getToken` for the server's bearer token. Safe to call repeatedly. */
export const setupInterceptors = (getToken: GetToken) => {
  serverGetToken = getToken;
};

export default api;
