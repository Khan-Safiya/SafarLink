import axios from 'axios';
import { SERVER_URL } from "../config";

const api = axios.create({
  baseURL: `${SERVER_URL}/api`,
});

let interceptorId: number | null = null;

/** Attach the Clerk session token to every request. Safe to call repeatedly (replaces the previous interceptor). */
export const setupInterceptors = (getToken: () => Promise<string | null>) => {
  if (interceptorId !== null) api.interceptors.request.eject(interceptorId);
  interceptorId = api.interceptors.request.use(async (config) => {
    const token = await getToken();
    if (token) {
      config.headers.Authorization = `Bearer ${token}`;
    }
    return config;
  });
};

export default api;
