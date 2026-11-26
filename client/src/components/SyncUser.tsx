import { useUser, useAuth } from "@clerk/clerk-react";
import { useEffect } from "react";
import api, { setupInterceptors } from "../api/axios";
import { setupChatbotInterceptors } from "../api/chatbotApi";

export const SyncUser = () => {
    const { user, isLoaded } = useUser();
    const { getToken } = useAuth();

    useEffect(() => {
        if (isLoaded && user) {
            setupInterceptors(getToken);
            setupChatbotInterceptors(getToken);

            // Guests have no email address and nothing to sync; their data is removed with the account.
            if (user.publicMetadata?.guest === true) return;

            const sync = async () => {
                try {
                    await api.post('/users/sync', {
                        email: user.primaryEmailAddress?.emailAddress,
                        name: user.fullName,
                    });
                    console.log("User synced with backend");
                } catch (error) {
                    console.error("Error syncing user:", error);
                }
            };

            sync();
        }
    }, [isLoaded, user, getToken]);

    return null;
};
