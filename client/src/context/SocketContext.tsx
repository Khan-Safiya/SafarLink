import React, { createContext, useContext, useEffect, useState } from 'react';
import { io, Socket } from 'socket.io-client';
import { useAuth } from '@clerk/clerk-react';
import { SERVER_URL } from "../config";

interface SocketContextType {
    socket: Socket | null;
    joinRide: (rideId: string) => void;
    sendLocationUpdate: (rideId: string, lat: number, lng: number) => void;
    joinRouteWatch: (routeId: string) => void;
    leaveRouteWatch: (routeId: string) => void;
}

const SocketContext = createContext<SocketContextType | undefined>(undefined);

export const SocketProvider = ({ children }: { children: React.ReactNode }) => {
    const [socket, setSocket] = useState<Socket | null>(null);
    const { isSignedIn, getToken } = useAuth();

    useEffect(() => {
        if (isSignedIn) {
            // The server rejects sockets without a valid session token. `auth` is re-read on every reconnect.
            const newSocket = io(SERVER_URL, {
                auth: (cb) => { getToken().then((token) => cb({ token })).catch(() => cb({})); },
            });
            setSocket(newSocket);
            return () => { newSocket.disconnect(); };
        }
    }, [isSignedIn, getToken]);

    const joinRide = (rideId: string) => socket?.emit('join_ride', rideId);

    const sendLocationUpdate = (rideId: string, lat: number, lng: number) =>
        socket?.emit('update_location', { rideId, lat, lng });

    const joinRouteWatch = (routeId: string) => socket?.emit('join_route_watch', routeId);

    const leaveRouteWatch = (routeId: string) => socket?.emit('leave_route_watch', routeId);

    return (
        <SocketContext.Provider value={{
            socket, joinRide, sendLocationUpdate,
            joinRouteWatch, leaveRouteWatch,
        }}>
            {children}
        </SocketContext.Provider>
    );
};

export const useSocket = () => {
    const context = useContext(SocketContext);
    if (!context) throw new Error('useSocket must be used within a SocketProvider');
    return context;
};
