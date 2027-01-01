import { useSyncExternalStore, useCallback } from 'react';
import {
  subscribeToStore,
  getSubscribedTopics,
  getMutedTopics,
  subscribeTopic,
  unsubscribeTopic,
  toggleTopic,
  muteTopic,
  unmuteTopic,
  isSubscribed as isSubscribedFn,
  isTopicMuted as isTopicMutedFn,
} from '../lib/subscribedTopics';

/**
 * Reactive access to the user's Subscribed Topics.
 *
 * Backed by the module-level store in lib/subscribedTopics so every
 * mount (the feed tab, the manage dialog, suggestion chips) stays in
 * sync and survives reloads via localStorage.
 */
export function useSubscribedTopics() {
  const topics = useSyncExternalStore(subscribeToStore, getSubscribedTopics, getSubscribedTopics);
  const mutedTopics = useSyncExternalStore(subscribeToStore, getMutedTopics, getMutedTopics);

  const subscribe = useCallback((t: string) => subscribeTopic(t), []);
  const unsubscribe = useCallback((t: string) => unsubscribeTopic(t), []);
  const toggle = useCallback((t: string) => toggleTopic(t), []);
  const mute = useCallback((t: string) => muteTopic(t), []);
  const unmute = useCallback((t: string) => unmuteTopic(t), []);
  const isSubscribed = useCallback((t: string) => isSubscribedFn(t), []);
  const isMuted = useCallback((t: string) => isTopicMutedFn(t), []);

  return { topics, mutedTopics, subscribe, unsubscribe, toggle, mute, unmute, isSubscribed, isMuted };
}
