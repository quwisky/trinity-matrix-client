---
title: Workspace and navigation
description: Keep semantic destinations, browser URLs, history, and focused conversations under Workspace ownership.
audience: developer
contentChannel: develop
canonicalTopic: architecture-workspace-navigation
pageType: explanation
platforms: [web, desktop, android, ios]
---

Workspace owns Trinity's canonical application destination. Routes are a presentation of that destination, not a competing source of navigation state.

## Navigate semantically {#semantic-navigation}

Call Workspace with an intent such as opening the room list, a room, or settings. The application surface adapter turns the committed destination into an Angular route and translates browser or host navigation back into Workspace state.

Feature libraries do not build URLs for another feature or mutate browser history directly. This keeps deep links, browser Back, native Back, account readiness, and responsive presentation on the same destination model.

## Preserve room-page lifetime {#room-route-lifetime}

The application route table uses one matcher for both `/rooms` and `/rooms/:roomId`. One route object allows Angular's route reuse behavior to retain the Rooms page while the selected room changes. Splitting those URLs into sibling route definitions would recreate the page and its scoped providers.

The room segment is encoded for a path; it is not the raw Matrix room ID. Use the shared Workspace encoding and decoding API rather than duplicating the URL format.

## Coordinate account readiness {#account-readiness}

Startup prepares the selected account's required Room Library projection before Workspace restores a saved destination. Workspace owns the transition from an unavailable or unready account to a committed surface. A component should not race startup by navigating as soon as it sees a client instance.

Startup does not wait for an account's first sync. The SDK replays its sync cache first, and that cache can be minutes old, so a restored room or space may not be held yet:

- A room its client does not hold yet is kept whatever the sync state; the conversation decides once the account is live-synced. Only a room whose client is not live, or whose id is malformed, is repaired.
- A space is judged by `SelectedRoomLibraryService.spaceAvailability`. It is `available` when a shown account has joined it. It is `unconfirmed` while the acting account has not completed a sync with its homeserver (`MatrixClientService.serverSynced`), or while another selected account has not loaded even its sync cache (`MatrixClientService.roomsPrepared`). Otherwise it is `unavailable`. A selected account whose client is not live does not count as holding it. An unconfirmed space stays selected; the sidebar reads "Loading space…" and marks its list busy.
- Workspace watches the selected space for the whole app lifetime (`WorkspaceSpaceRepair`). Once it is `unavailable` (the account synced without it, or it was removed, left elsewhere, or its account was unticked in the mixed view), Workspace returns the rail to Recent with a replacing repair and keeps the open room, which is then judged on its own. The watch waits while a Workspace transition or any Router navigation is in flight, while the app's own leave of that space is in flight, and while the view's account restarts. When another account became active without a switch, as after the shown account was removed or its session ended, the same repair opens the new active account's Recent. Outside `/rooms` it does nothing; the return restores through the same repair.
- The Inbox is a Workspace scope (`kind: 'inbox'`, `?view=inbox`), like Recent and a space: choosing it adds no history entry. It exists only while Settings' **Show the inbox** is on. `WorkspaceAvailability.inboxShown` reads that preference. A transition or restored destination that names the Inbox with it off lands on Recent, and `WorkspaceSpaceRepair` returns an open Inbox to Recent with a replacing repair when it is turned off. A switch that is unread or failed to read holds its default, on, so the view stays.
- A repair is a navigation the person did not make. Workspace marks it with Router `info` (`BACKGROUND_NAVIGATION_INFO` from `@trinity/util/ui`), and the runtime's post-navigation focus handling leaves focus where it is, so typing in the composer continues. When the control that held focus was removed (the space's pill or header goes with the space), focus moves to the nearest landmark that remains, else into the page.

Conversation Runtime retains the exact account-and-room timeline handle associated with focus and releases the previous handle when focus changes. Workspace chooses the focus; the conversation capability owns its room-bound state.

## Present room panels {#room-panels}

The open room panel (members, the threads list, a thread, pinned messages, media and files or search) is part of the Workspace destination, written as `?panel=` and, for a thread, `&root=`. `WorkspaceNavigationService.openPanel` and `closePanel` change it, and history follows the panel: opening one pushes an entry, and Back steps back through them at every width. Changing room drops the panel, except that the wide layout's roster follows to the account's next room; below `md` the roster drops too.

Width decides only how the panel is presented, so a resize adds no history:

- From the `members` breakpoint (1100px) up, the panel is a column beside the timeline.
- Between `md` (768px) and `members`, it is a drawer over the timeline, with a backdrop that dismisses it.
- Below `md`, it is a page of its own. It fills the conversation pane under the top safe area, over the room's header, timeline and composer. The room stays mounted and inert underneath, so its scroll position and draft are there on the way back. The panel's header leads with a Back button in place of the close button, first in reading and focus order, and focus moves into the page when it opens. Opening a page from the room slides it over the room, the way a room slides over its list, and the in-app Back to the room slides it off. Moving between pages, such as from the threads list to a thread and back, happens in place. A page's Back button steps back one history entry, the same as the platform's Back. The history marks keep that step inside the room in every in-app flow; after a stale mark it lands where the platform's Back would. From a thread opened from the threads list it returns to the list, then to the room. With no panel entry below, as after following a link to a thread, it closes to the room. The wide layout's close button closes the whole panel. A history step draws no slide, because the platform's swipe already has, and neither does a page arriving with its room. Reduce Motion collapses the slide as it does the room's. A page has no close drag of its own, because a rightward drag there is the platform's Back peek. The right-edge swipe still opens the roster from the room.

On iOS, WebKit's edge swipe is a history step. It is on for a panel page pushed over its room (`WorkspaceNavigationService.panelOverRoom`), and off at every width from `md` up, for one restored from a link with no entry below it, and for dialogs. The same switch enables WebKit's Forward swipe, which re-opens the panel entry above. Member info and room settings stay modal at every width.

## Present Settings sections {#settings-sections}

Below `md`, a Settings section is a page over the section list. That holds both in the Settings sheet and on a routed `/settings` page. Opening a section slides it over the list, and Back slides it off, using the same slide and Reduce Motion handling as a room over its list. Wide layouts show both panes, with no slide.

- **Routed page.** A section is a route of its own, so WebKit's edge swipe is a history step there, and a history step draws no slide.
- **Sheet.** The sheet adds one history entry per section, at the same URL and marked `trinitySettingsSection` in its state. The router skips a step between those entries, so the sheet follows the entry it lands on. Back, browser Back and Android Back step from a section to the list, and the next Back closes the sheet. Closing the sheet with ×, the scrim or a drag pops the entries it added.
- **Sheet swipe.** WebKit's swipe stays off while a dialog is open. In its place, the sheet's section follows a swipe from its leading edge and goes back past a threshold.

## Keep route behavior centralized {#route-behavior}

Public authentication routes remain reachable without an account. Product routes use application guards, the empty path redirects to rooms, and the final wildcard recovers stale same-origin navigations. Add route-specific behavior in the composition root and application adapters, not in a reusable component.

Read [capability ownership](../capability-ownership/) for the owner table and [host capabilities](../host-capabilities/) for deep-link and Back integration.
