import { create } from 'zustand';
import { currentKnowledgeDate, getToday } from './temporal';
export type Persona = 'steward' | 'ops' | 'governance';

/** Dates a surface fixed for itself, such as a certified close. The assistant reads at these while the surface is open. */
export interface PinnedDates {
  asOfDate: string;
  /** An exact knowledge instant (ISO timestamp). */
  knowledgeDate: string;
  /** What fixed them, such as "Certified 21 Oct 2026, 14:03 UTC by Pat". */
  label: string;
}

/**
 * A row or value the person brought to the assistant, shown above the input as
 * "Selected:" and sent with each question. A page tags the row whose key matches.
 */
export interface ChatSelection {
  /** The page's own id for the row, such as a grid row id. */
  key: string;
  /** How the chip names it, such as "Sector share · Consumer brands". */
  label: string;
  /** The figures the row shows, so the assistant reads what the person sees. */
  facts?: Record<string, unknown>;
  /** The page it was picked on. It is let go when the person leaves that page. */
  path?: string;
  /** The empty state's opening line for it, such as "Price on Acme Loan is 98.5 as of ...". */
  summary?: string;
  /** Questions about it, shown under Suggested. */
  suggestions?: string[];
  /** Set by askAbout: each pick starts its own conversation. */
  startedAt?: number;
}

interface TemporalState {
  asOfDate: string;
  knowledgeDate: string;
  persona: Persona;
  /** Whether the assistant popout is open. Shared so the top bar icon can toggle it. */
  chatOpen: boolean;
  /**
   * Whether the docked assistant is widened to two thirds of the space beside the
   * sidebar, so the conversation is the main thing on screen. Kept per browser.
   */
  chatWide: boolean;
  /** A question asked from outside the panel, waiting for the panel to send it. */
  chatDraft: string | null;
  /** The row the person is asking about, picked with Ask Assistant. */
  chatSelection: ChatSelection | null;
  /** How many changes the person has confirmed in the assistant. A page that shows what they change asks again. */
  changesConfirmed: number;
  /** Set while a surface reads at fixed dates (a certification). Null otherwise. */
  pinnedDates: PinnedDates | null;
  setPinnedDates: (dates: PinnedDates | null) => void;
  setAsOfDate: (date: string) => void;
  setKnowledgeDate: (date: string) => void;
  setPersona: (persona: Persona) => void;
  setChatOpen: (open: boolean) => void;
  toggleChat: () => void;
  /** Widens or narrows the docked assistant and remembers the choice. */
  setChatWide: (wide: boolean) => void;
  /** Opens the assistant and has it send this question. */
  askAssistant: (text: string) => void;
  clearChatDraft: () => void;
  /**
   * Opens the assistant on a row or value in a new conversation: it shows as
   * "Selected:" above the input and the empty state is about it.
   */
  askAbout: (selection: ChatSelection) => void;
  setChatSelection: (selection: ChatSelection | null) => void;
  noteChangeConfirmed: () => void;
  resetToToday: () => void;
  /**
   * Goes up each time the person picks another view scope. Screens that list
   * records read it with the dates, so they read their lists again in place.
   */
  viewScopeVersion: number;
  bumpViewScope: () => void;
}

/** Where the assistant's width choice is kept, beside the sidebar's collapsed choice. */
export const CHAT_WIDE_KEY = 'tapestr-chat-wide';

/** Reads the saved width choice. False when nothing is saved or storage is unavailable. */
export function readChatWide(): boolean {
  try {
    return typeof window !== 'undefined' && window.localStorage.getItem(CHAT_WIDE_KEY) === '1';
  } catch {
    return false;
  }
}

function writeChatWide(wide: boolean) {
  try {
    window.localStorage.setItem(CHAT_WIDE_KEY, wide ? '1' : '0');
  } catch {
    /* Storage can be unavailable in private modes. */
  }
}

export const useTemporalStore = create<TemporalState>((set) => ({
  asOfDate: getToday(),
  knowledgeDate: currentKnowledgeDate(),
  persona: 'ops',
  chatOpen: false,
  chatWide: false,
  chatDraft: null,
  chatSelection: null,
  changesConfirmed: 0,
  pinnedDates: null,
  setPinnedDates: (pinnedDates) => set({ pinnedDates }),
  setAsOfDate: (date) => set({ asOfDate: date }),
  setKnowledgeDate: (date) => set({ knowledgeDate: date }),
  setPersona: (persona) => set({ persona }),
  setChatOpen: (open) => set({ chatOpen: open }),
  toggleChat: () => set((state) => ({ chatOpen: !state.chatOpen })),
  setChatWide: (wide) => {
    writeChatWide(wide);
    set({ chatWide: wide });
  },
  askAssistant: (text) => {
    const draft = text.trim();
    if (draft) set({ chatOpen: true, chatDraft: draft });
  },
  clearChatDraft: () => set({ chatDraft: null }),
  askAbout: (selection) => set({
    chatOpen: true,
    chatSelection: {
      ...selection,
      path: selection.path ?? (typeof window !== 'undefined' ? window.location.pathname : undefined),
      startedAt: Date.now(),
    },
  }),
  setChatSelection: (chatSelection) => set({ chatSelection }),
  noteChangeConfirmed: () => set((state) => ({ changesConfirmed: state.changesConfirmed + 1 })),
  resetToToday: () => set({ asOfDate: getToday(), knowledgeDate: currentKnowledgeDate() }),
  viewScopeVersion: 0,
  bumpViewScope: () => set((state) => ({ viewScopeVersion: state.viewScopeVersion + 1 })),
}));
