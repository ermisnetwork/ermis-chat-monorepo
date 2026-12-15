---
name: add-ws-event
description: Integrate a new backend WebSocket real-time event end-to-end across packages/ermis-chat-sdk and packages/ermis-chat-react without memory leaks. Use when adding or wiring a new WebSocket event in ermis-chat-monorepo or uhm-chat-external.
---

# Adding a New WebSocket Event

When the backend introduces a new real-time WebSocket event, integrate it end-to-end across the SDK and React UI layers:

1. **Define the Event Type (`packages/ermis-chat-sdk`):**
   - Add the new literal event string (e.g., `member.updated`) to `EVENT_MAP` and `<ErmisChatGenerics>` types.
   - Add strongly typed payload interfaces in `types.ts` matching the backend event contract (`bellboy/docs/e2ee_events.md` or API docs).

2. **Handle in Client (`packages/ermis-chat-sdk/src/client.ts`):**
   - Inside `_handleClientEvent(event: Event<ErmisChatGenerics>)`:
     - Handle `event.type === '<your_new_event>'`.
     - Fetch missing dependent metadata via existing helpers (e.g., `ensureMembersUserInfoLoaded`) when required.
     - Apply channel-scoped mutations to `this.activeChannels[event.cid].state` and global mutations to `ClientState`.
     - Queue post-dispatch side effects cleanly without blocking unrelated events.

3. **Dispatch to Listeners:**
   - Events route automatically to `client.on('<your_new_event>', ...)` consumers once handled through `dispatchEvent()`. Avoid custom duplicate dispatchers unless strictly justified.

4. **React UI Integration (`packages/ermis-chat-react` / `apps/uhm-chat`):**
   - Subscribe inside a custom hook (keep components dumb) and always unsubscribe on unmount:
     ```tsx
     useEffect(() => {
       const listener = client.on('your_new_event', (event) => {
         // Handle UI state update
       });
       return () => listener.unsubscribe();
     }, [client]);
     ```

5. **Verify:**
   - Add unit/event-handling test coverage in `packages/ermis-chat-sdk` and verify TypeScript compilation (`tsc --noEmit`) plus package builds (`npm run build:sdk`, `npm run build:react`).
