/**
 * Session panel plugin, browser half: a Session header toggle and a floating
 * panel in the Chat View's aside. The panel draws the titles of custom
 * environment/context sections registered in `conversation.session.panel.section`
 * alongside live activity sections rendered uniformly from the
 * `sessionPanelActivities` service, lays out marked rows, and offers the fold
 * control and row hover details Factories. It ships no sections of its own; an
 * empty roster renders nothing.
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-chat/client'
import type {} from '@deepseek-ai/dsh-client-connection/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import { SessionPanelActivityHub, type SessionPanelActivities } from './activities.ts'
import { islandSource } from './island.ts'
import { PanelDetails } from './PanelDetails.tsx'
import { PanelFold } from './PanelFold.tsx'
import { SessionPanel } from './SessionPanel.tsx'
import { SessionPanelToggle } from './SessionPanelToggle.tsx'
import { sectionSource } from './sections.ts'
import type { SessionPanelInjected, SessionPanelToggleInjected } from './slots.ts'
import { SessionPanelState } from './visibility.ts'
import { de, en, es, fr, ja, NS, pt, ru, zh, type SessionPanelKey } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Session panel copy. */
    sessionPanel: SessionPanelKey
  }
}

export type {
  PanelDetailsFact, PanelDetailsProps, PanelDetailsStatus, PanelFoldProps,
  SessionPanelActivityItemActionsOwnerProps, SessionPanelActivityItemContentOwnerProps,
  SessionPanelActivityItemDetailsOwnerProps,
  SessionPanelActivityItemStatusOwnerProps, SessionPanelPresentation, SessionPanelSectionOwnerProps,
} from './slots.ts'
export type {
  SessionPanelActivities, SessionPanelActivity, SessionPanelActivityItem, SessionPanelActivityItemAction,
  SessionPanelActivityItemDetails, SessionPanelActivityItemStatus, SessionPanelActivityItemUsage,
} from './activities.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Where plugins report the work of Sessions; the Session panel and Session island read from it. */
    sessionPanelActivities: SessionPanelActivities
  }
}

/**
 * Required services: the slot registry, dictionaries, the Host facts of the Remote carrier, and the `uiResponsive`
 * owner of the panel's `useMediaQuery` prop.
 */
export const inject = ['slots', 'locale', 'remote', 'uiResponsive']

/**
 * Client plugin body: register the dictionaries, provide `sessionPanelActivities`,
 * and register the fold control and row details Factories, the header toggle,
 * and the panel. Its slot sections come from other plugins' registrations.
 * @param ctx - client root context.
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'ui-session-panel: dictionaries')
  const state = new SessionPanelState()
  ctx.effect(() => () => { state.dispose() }, 'ui-session-panel: overlay follower and dock probes')
  const activities = new SessionPanelActivityHub()
  const sections = sectionSource(ctx, activities.registeredActivities)
  const island = islandSource(activities, sections)
  const disposeActivities = ctx.reflect.provide('sessionPanelActivities', activities)
  ctx.effect(() => () => {
    void disposeActivities()
    activities.dispose()
  }, 'ui-session-panel: session activities')

  ctx.slots.registerFactory({ name: 'conversation.session.panel.fold', scope: 'root' }, PanelFold)
  ctx.slots.registerFactory({ name: 'conversation.session.panel.details', scope: 'root' }, PanelDetails)

  ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register({
    name: 'conversation.session.header.utilities',
    id: 'session-panel',
    // The first utility: left of change requests, sharing, and the schedule catalog.
    order: -10,
    locale: NS,
    children: {
      'conversation.session.panel.activity.icon': { kind: 'keyed', scope: 'session', inline: true },
    },
    inject: (): SessionPanelToggleInjected => ({
      hooks: { visibility: state.visibility, dockable: state.dockable, island },
      toggle: (sessionId) => { state.toggle(sessionId) },
      watchIsland: sessionId => activities.hold(sessionId),
    }),
  }, SessionPanelToggle))

  ctx.slots.inject('conversation.chat.aside', () => ctx.slots.register({
    name: 'conversation.chat.aside',
    locale: NS,
    children: {
      'conversation.session.panel.section': { kind: 'list', scope: 'session' },
      'conversation.session.panel.section.actions': { kind: 'keyed', scope: 'session' },
      'conversation.session.panel.activity.item.status': { kind: 'keyed', scope: 'session', inline: true },
      'conversation.session.panel.activity.item.details': { kind: 'keyed', scope: 'session' },
      'conversation.session.panel.activity.item.content': { kind: 'keyed', scope: 'session' },
      'conversation.session.panel.activity.item.actions': { kind: 'keyed', scope: 'session', inline: true },
    },
    inject: (): SessionPanelInjected => ({
      hooks: { visibility: state.visibility, sections, probes: state.probes, activityItems: activities.items },
      watchActivityItems: sessionId => activities.hold(sessionId),
      createProbeRef: (sessionId, probe) => state.createProbeRef(sessionId, probe),
      closeOverlay: (sessionId) => { state.closeOverlay(sessionId) },
      moveSection: (id, target, placement) => { sections.move(id, target, placement) },
    }),
  }, SessionPanel))
}
