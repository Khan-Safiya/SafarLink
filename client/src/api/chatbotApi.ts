import axios from 'axios';
import type { Root } from '../types/chatbotRoute';
import type { AppAssistantResponse } from '../types/appAssistant';
import type { BookingRequest, BookingResult } from '../types/booking';
import { CHATBOT_URL } from "../config";

export const chatbotAxios = axios.create({
  baseURL: CHATBOT_URL,
});

type GetToken = () => Promise<string | null>;

/** Clerk's browser global; lets the chatbot calls authenticate on pages that never mount SyncUser. */
const clerkGlobalToken: GetToken = async () => {
  const clerk = (window as unknown as { Clerk?: { session?: { getToken: GetToken } | null } }).Clerk;
  return (await clerk?.session?.getToken()) ?? null;
};

let chatbotGetToken: GetToken = clerkGlobalToken;

chatbotAxios.interceptors.request.use(async (config) => {
  const token = await chatbotGetToken();
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

/** The current Clerk session token for AI-service calls made outside axios (e.g. the planner stream). */
export const chatbotToken = (): Promise<string | null> => chatbotGetToken();

/** Use this Clerk `getToken` for the chatbot's bearer token (the AI service requires a Clerk session JWT). */
export const setupChatbotInterceptors = (getToken: GetToken) => {
  chatbotGetToken = getToken;
};

/**
 * Send a natural-language travel query to the chatbot route agent.
 * Returns structured multi-modal transit route data.
 */
export async function fetchChatbotRoute(query: string): Promise<Root> {
  const response = await chatbotAxios.post<Root>('/agent', { query });
  return response.data;
}

/**
 * Send a question to the SafarLink App Assistant.
 * Answers app-related or travel-related questions; refuses off-topic queries.
 */
export async function fetchAppAssistant(query: string): Promise<AppAssistantResponse> {
  const response = await chatbotAxios.post<AppAssistantResponse>('/app-assistant', { query });
  return response.data;
}

/**
 * Book a multi-modal transit journey.
 * Returns a mock confirmed e-ticket with PNR and payment confirmation.
 */
export async function bookJourney(request: BookingRequest): Promise<BookingResult> {
  const response = await chatbotAxios.post<BookingResult>('/book', request);
  return response.data;
}
