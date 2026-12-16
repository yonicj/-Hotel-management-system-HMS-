'use client';

import { useEffect, useRef, useState } from 'react';
import { io, Socket } from 'socket.io-client';
import { useQueryClient } from '@tanstack/react-query';
import { RoomStatusChangedEventPayload, SOCKET_EVENTS } from '@ehms/types';
import { useAuthStore } from '@/stores/auth.store';
import type { FloorRoomRackGroup } from '@/features/front-desk/types';
import { getSocketServerOrigin } from '@/features/front-desk/utils';

export type SocketConnectionState = 'connected' | 'connecting' | 'reconnecting' | 'disconnected';

interface UseRoomStatusSocketOptions {
  enabled?: boolean;
  onRoomStatusChanged?: (payload: RoomStatusChangedEventPayload) => void;
}

/**
 * Authenticated Socket.IO listener for live room:status-changed updates.
 * - Authenticates via the in-memory JWT access token in the handshake.
 * - Updates the TanStack Query ['front-desk', 'room-rack'] cache immediately on event receipt.
 * - Refetches the room rack and front-desk queries cleanly after any reconnect.
 */
export function useRoomStatusSocket(options: UseRoomStatusSocketOptions = {}) {
  const { enabled = true, onRoomStatusChanged } = options;
  const token = useAuthStore((s) => s.token);
  const queryClient = useQueryClient();

  const [connectionState, setConnectionState] = useState<SocketConnectionState>('disconnected');
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string | null>(null);

  const hasConnectedBeforeRef = useRef(false);
  const callbackRef = useRef(onRoomStatusChanged);
  callbackRef.current = onRoomStatusChanged;

  useEffect(() => {
    if (!enabled || !token) {
      setConnectionState('disconnected');
      return;
    }

    hasConnectedBeforeRef.current = false;
    setConnectionState('connecting');

    const socket: Socket = io(getSocketServerOrigin(), {
      auth: { token },
      transports: ['websocket', 'polling'],
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 5000,
    });

    const handleConnect = () => {
      const isReconnect = hasConnectedBeforeRef.current;
      hasConnectedBeforeRef.current = true;
      setConnectionState('connected');

      if (isReconnect) {
        // After a reconnect, refetch the rack and front-desk state so missed events are reconciled.
        queryClient.invalidateQueries({ queryKey: ['front-desk', 'room-rack'] });
        queryClient.invalidateQueries({ queryKey: ['front-desk', 'summary'] });
        queryClient.invalidateQueries({ queryKey: ['front-desk', 'in-house'] });
        queryClient.invalidateQueries({ queryKey: ['front-desk', 'arrivals'] });
        queryClient.invalidateQueries({ queryKey: ['front-desk', 'departures'] });
        queryClient.invalidateQueries({ queryKey: ['front-desk', 'check-in-detail'] });
        queryClient.invalidateQueries({ queryKey: ['front-desk', 'assignable-rooms'] });
      }
    };

    const handleDisconnect = () => {
      setConnectionState(socket.active ? 'reconnecting' : 'disconnected');
    };

    const handleReconnectAttempt = () => {
      setConnectionState('reconnecting');
    };

    const handleConnectError = () => {
      setConnectionState(socket.active ? 'reconnecting' : 'disconnected');
    };

    const handleRoomStatusChanged = (payload: RoomStatusChangedEventPayload) => {
      setLastUpdatedAt(new Date().toISOString());

      // Optimistically update the Room Rack TanStack Query cache without waiting for a refresh.
      queryClient.setQueryData<FloorRoomRackGroup[]>(['front-desk', 'room-rack'], (current) => {
        if (!Array.isArray(current)) return current;
        return current.map((floor) => ({
          ...floor,
          rooms: floor.rooms.map((room) =>
            room.id === payload.roomId
              ? {
                  ...room,
                  status: payload.newStatus,
                  effectiveStatus: payload.effectiveStatus,
                }
              : room
          ),
        }));
      });

      // Synchronize full room metadata, guest/task flags, and counters in the background.
      queryClient.invalidateQueries({ queryKey: ['front-desk', 'room-rack'] });
      queryClient.invalidateQueries({ queryKey: ['front-desk', 'summary'] });
      queryClient.invalidateQueries({ queryKey: ['front-desk', 'in-house'] });
      queryClient.invalidateQueries({ queryKey: ['front-desk', 'arrivals'] });
      queryClient.invalidateQueries({ queryKey: ['front-desk', 'departures'] });
      queryClient.invalidateQueries({ queryKey: ['front-desk', 'check-in-detail'] });
      queryClient.invalidateQueries({ queryKey: ['front-desk', 'assignable-rooms'] });
      queryClient.invalidateQueries({ queryKey: ['rooms'] });
      queryClient.invalidateQueries({ queryKey: ['housekeeping'] });
      queryClient.invalidateQueries({ queryKey: ['maintenance'] });

      callbackRef.current?.(payload);
    };

    socket.on('connect', handleConnect);
    socket.on('disconnect', handleDisconnect);
    socket.io.on('reconnect_attempt', handleReconnectAttempt);
    socket.on('connect_error', handleConnectError);
    socket.on(SOCKET_EVENTS.ROOM_STATUS_CHANGED, handleRoomStatusChanged);

    return () => {
      socket.off('connect', handleConnect);
      socket.off('disconnect', handleDisconnect);
      socket.io.off('reconnect_attempt', handleReconnectAttempt);
      socket.off('connect_error', handleConnectError);
      socket.off(SOCKET_EVENTS.ROOM_STATUS_CHANGED, handleRoomStatusChanged);
      socket.disconnect();
    };
  }, [enabled, token, queryClient]);

  return {
    connectionState,
    lastUpdatedAt,
  };
}
