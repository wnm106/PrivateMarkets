'use client';

import { ChatGlyph } from './ChatIcon';
import { usePathname, useRouter } from 'next/navigation';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { confirmHeldAction, sendGeminiMessage, ChatMessage, ChatContext, type HeldActionView } from '@/lib/gemini';
import { applyProgress, type ChatProgressStep } from '@/lib/chat-progress';
import { ChatWorked, ChatWorking } from '@/components/layout/ChatWorking';
import { followInternalLink, markdownToHtml, parseChatMessageFollowUps, parseChatMessageQuestions } from '@/lib/markdown';
import { showRowInPage } from '@/lib/chat-selection';
import { ChatQuestionChoices } from '@/components/layout/ChatQuestionChoices';
import { ChatDraftPreview } from '@/components/layout/ChatDraftPreview';
import { extractProposals, mergedProposal, withoutProposals } from '@/lib/chat-proposals';
import { changeSummary } from '@/lib/change-summary';
import { readChatWide, useTemporalStore } from '@/lib/store';
import {
  ChatConversation,
  deleteConversation,
  fetchConversation,
  listConversations,
  renameConversation,
  uploadAttachment,
  attachmentUrl,
} from '@/lib/chat-history';
import {
  CHAT_ATTACHMENT_ACCEPT,
  MAX_ATTACHMENTS_PER_TURN,
  MAX_ATTACHMENT_BYTES,
  formatBytes,
  isImage,
} from '@/lib/chat-attachments';
import {
  applyProposalToDesigner,
  getDesignerState,
  subscribeDesigner,
  type DesignerBridgeState,
} from '@/lib/designer-bridge';
import {
  getViewContext,
  subscribeViewContext,
  type PageAssist,
  type ViewFocus,
} from '@/lib/view-context';
import {
  skillById,
  viewFromStored,
  type SkillState,
  type SkillView,
} from '@tapestrai/mcp-server/src/lib/chat-skills';
import { AttributeInspectPanel, useDetailDrawer } from '@/components/detail/AttributeInspect';
import { ChatMentionPicker, type MentionPickerHandle } from './ChatMentionPicker';
import {
  MENTION_KIND_LABEL,
  activeMentionQuery,
  encodeMentions,
  mentionPlainText,
  mentionsStillInText,
  splitMentions,
  type ChatMention,
} from '@/lib/chat-mentions';

/** A file the user has staged but not yet sent. */
interface StagedAttachment {
  localId: string;
  file: File;
  /** Set once the upload succeeds; null while uploading or if it failed. */
  uploadedId: string | null;
  previewUrl: string | null;
  error: string | null;
  uploading: boolean;
}

interface PanelMessage extends ChatMessage {
  attachments?: Array<{ id?: string; file_name: string; mime_type: string; previewUrl?: string | null }>;
  /** Fenced json proposals parsed from the assistant's reply. */
  proposals?: Array<{ raw: string; value: Record<string, any> }>;
  /** Outside changes the assistant asked for. Each runs only if the person presses Confirm. */
  heldActions?: HeldActionView[];
  /** What the assistant did while it worked on this reply, and how long it took. */
  progress?: ChatProgressStep[];
  workedMs?: number;
}

type HeldState = { status: 'running' | 'done' | 'declined' | 'failed'; text?: string };

interface ChatPanelProps {
  context?: ChatContext;
  /**
   * Tool profile to run under. Omit to let the page decide: an open report
   * designer promotes this surface into report-designer mode automatically.
   */
  toolContext?: ChatContext['toolContext'];
  /** The whole screen, always open, with no close button: the /chat page and the iOS app. */
  fullScreen?: boolean;
  /** Opens a link in an answer. Defaults to going there in this tab. */
  onInternalLink?: (href: string) => void;
}


/** Tab labels the page published, in order, for the empty state's opening line. */
function publishedTabLabels(pageData: Record<string, unknown> | null): string[] {
  const tabs = pageData?.tabs;
  if (!tabs || typeof tabs !== 'object') return [];
  return Object.values(tabs as Record<string, { label?: unknown }>)
    .map((tab) => (typeof tab?.label === 'string' ? tab.label : ''))
    .filter(Boolean);
}

/** "a, b and c". */
function listWords(items: string[]): string {
  if (items.length < 2) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/**
 * The app's single assistant surface: a column docked beside the page, under the top bar.
 * It answers general questions, explores data and designs reports, and accepts
 * screenshots or reference documents to design against. A right-click on a
 * value slides that attribute's sources over the conversation, inside this panel.
 */
export function ChatPanel({ context, toolContext, fullScreen = false, onInternalLink }: ChatPanelProps) {
  const dockOpen = useTemporalStore((state) => state.chatOpen);
  const isOpen = fullScreen || dockOpen;
  const setChatOpen = useTemporalStore((state) => state.setChatOpen);
  const chatWide = useTemporalStore((state) => state.chatWide);
  const setChatWide = useTemporalStore((state) => state.setChatWide);
  const chatDraft = useTemporalStore((state) => state.chatDraft);
  const chatSelection = useTemporalStore((state) => state.chatSelection);
  const setChatSelection = useTemporalStore((state) => state.setChatSelection);
  const clearChatDraft = useTemporalStore((state) => state.clearChatDraft);
  const noteChangeConfirmed = useTemporalStore((state) => state.noteChangeConfirmed);
  const inspect = useDetailDrawer();
  const inspectOpen = inspect.view != null;
  const asOfDate = useTemporalStore((state) => state.asOfDate);
  const knowledgeDate = useTemporalStore((state) => state.knowledgeDate);
  // A certified surface reads at its own dates. The assistant reads at the same ones.
  const pinnedDates = useTemporalStore((state) => state.pinnedDates);

  const router = useRouter();
  const pathname = usePathname() || '/';
  const [messages, setMessages] = useState<PanelMessage[]>([]);
  const [input, setInput] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  /** The steps of the reply being worked on, shown live while it loads. */
  const [working, setWorking] = useState<{ steps: ChatProgressStep[]; startedAt: number } | null>(null);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [conversations, setConversations] = useState<ChatConversation[]>([]);
  const [showHistory, setShowHistory] = useState(false);
  const [showPageData, setShowPageData] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState('');
  const [confirmingDeleteId, setConfirmingDeleteId] = useState<string | null>(null);
  const [staged, setStaged] = useState<StagedAttachment[]>([]);
  const [dragActive, setDragActive] = useState(false);
  const [designer, setDesigner] = useState<DesignerBridgeState>(() => getDesignerState());
  const [viewFocus, setViewFocus] = useState<ViewFocus | null>(() => getViewContext().focus);
  const [pageData, setPageData] = useState<Record<string, unknown> | null>(() => getViewContext().pageData);
  const [pageAssist, setPageAssist] = useState<PageAssist | null>(() => getViewContext().assist);
  const [appliedProposals, setAppliedProposals] = useState<Record<string, boolean>>({});
  const [heldStates, setHeldStates] = useState<Record<string, HeldState>>({});
  const [copiedIndex, setCopiedIndex] = useState<number | null>(null);
  const [skillView, setSkillView] = useState<SkillView | null>(null);
  /** Entities, attributes and people picked with @ for the message being typed. */
  const [mentions, setMentions] = useState<ChatMention[]>([]);
  /** The @ being typed at the caret, while the list is open. */
  const [mentionQuery, setMentionQuery] = useState<{ start: number; query: string } | null>(null);
  const mentionPickerRef = useRef<MentionPickerHandle>(null);
  /** Where the caret goes once a pick is in the box. */
  const pendingCaretRef = useRef<number | null>(null);
  /** The @ the person closed with Escape. It stays closed until the caret leaves it. */
  const dismissedMentionRef = useRef<number | null>(null);
  const skillStateRef = useRef<SkillState | null>(null);

  const messagesBoxRef = useRef<HTMLDivElement>(null);
  const responseRowRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const copiedTimer = useRef<number | null>(null);
  useEffect(() => () => {
    if (copiedTimer.current != null) window.clearTimeout(copiedTimer.current);
  }, []);
  // Mirrors conversationId for the upload closures, so every file in a batch
  // lands in the same thread.
  const conversationIdRef = useRef<string | null>(null);

  // Track whether a report designer is open, so this one surface can also serve
  // as the design assistant and proposals have somewhere to land.
  useEffect(() => {
    const unsubscribe = subscribeDesigner(setDesigner);
    return () => {
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    const unsubscribe = subscribeViewContext((next) => {
      setViewFocus(next.focus);
      setPageData(next.pageData);
      setPageAssist(next.assist);
    });
    return () => {
      unsubscribe();
    };
  }, []);

  // Closing the assistant from anywhere else dismisses details too. Only the
  // open-to-closed edge counts, so a right-click cannot clear the view it just set.
  const assistantWasOpen = useRef(isOpen);
  useEffect(() => {
    if (assistantWasOpen.current && !isOpen) inspect.close();
    assistantWasOpen.current = isOpen;
  }, [isOpen, inspect.close]);

  const activeDesigner = designer.active;
  // The design as it stands after each reply: every proposal so far, later fields over earlier.
  const designAt = (index: number) =>
    mergedProposal(messages.slice(0, index + 1).flatMap((m) => (m.role === 'model' ? m.proposals ?? [] : [])));
  const lastProposalIndex = messages.reduce((last, m, i) => (m.role === 'model' && m.proposals?.length ? i : last), -1);
  // An explicit profile wins; otherwise a designer on the page promotes the
  // default chat into report-designer mode.
  const effectiveToolContext = toolContext
    ?? (activeDesigner ? (activeDesigner.kind === 'experience' ? 'experience-designer' : 'report-designer') : context?.toolContext);
  const designerSkill =
    activeDesigner?.kind === 'narrative'
      ? 'design-narrative'
      : activeDesigner?.kind === 'dashboard'
        ? 'design-dashboard'
        : activeDesigner?.kind === 'experience'
          ? 'design-experience'
          : undefined;
  const guidedSkill = skillById(designerSkill) ?? (skillView ? skillById(skillView.id) : null);

  const screenLabel = activeDesigner
    ? `Designing ${activeDesigner.kind === 'experience' ? 'an experience' : `a ${activeDesigner.kind}`}`
    : viewFocus
      ? `${viewFocus.activity === 'editing' ? 'Editing' : viewFocus.activity === 'creating' ? 'Creating' : 'Viewing'} ${viewFocus.label}${viewFocus.summary ? ` · ${viewFocus.summary}` : ''}`
      : context?.page || 'Contextual MDM copilot';
  // The row picked with Ask Assistant belongs to the page it was picked on.
  const selection = chatSelection && (!chatSelection.path || chatSelection.path === pathname) ? chatSelection : null;
  useEffect(() => {
    if (chatSelection?.path && chatSelection.path !== pathname) setChatSelection(null);
  }, [chatSelection, pathname, setChatSelection]);

  const livePage = useMemo(() => {
    if (!viewFocus && !pageData && !selection) return null;
    const deal = viewFocus?.snapshot && typeof viewFocus.snapshot === 'object' ? viewFocus.snapshot : {};
    return {
      ...(viewFocus ? {
        page: viewFocus.label,
        section: viewFocus.summary,
        kind: viewFocus.kind,
        activity: viewFocus.activity || 'viewing',
      } : {}),
      ...deal,
      ...(pageData || {}),
      ...(selection ? { selected: { key: selection.key, label: selection.label, ...(selection.facts || {}) } } : {}),
    };
  }, [pageData, viewFocus, selection]);

  // What the header tag and the empty state call this page.
  const pageName = activeDesigner
    ? `${activeDesigner.kind.charAt(0).toUpperCase()}${activeDesigner.kind.slice(1)} designer`
    : viewFocus?.label || context?.page || null;
  const tabLabels = publishedTabLabels(pageData);
  const pageSummary = selection?.summary
    || pageAssist?.summary
    || (viewFocus?.summary ? `I can see ${viewFocus.label}: ${viewFocus.summary}.` : '')
    || (tabLabels.length ? `I can read every tab on this page: ${listWords(tabLabels)}.` : '')
    || (livePage ? 'I can read the data on this page.' : 'Ask about entities, data quality or lineage, or attach a screenshot to work from.');
  const suggestions = (selection?.suggestions?.length
    ? selection.suggestions
    : pageAssist?.suggestions?.length
    ? pageAssist.suggestions
    : [
        ...tabLabels.slice(0, 2).map((label) => `What stands out on the ${label} tab?`),
        livePage ? 'What needs my attention on this page?' : 'What needs my attention today?',
        'How do I use this page?',
      ]
  ).slice(0, 4);

  const requestContext: ChatContext = useMemo(
    () => ({
      ...context,
      path: pathname,
      asOfDate: pinnedDates?.asOfDate ?? asOfDate,
      knowledgeDate: pinnedDates?.knowledgeDate ?? knowledgeDate,
      ...(pinnedDates ? { datesPinnedBy: pinnedDates.label } : {}),
      toolContext: effectiveToolContext,
      skill: designerSkill,
      ...(viewFocus
        ? {
            domainCode: viewFocus.domainCode || context?.domainCode,
            entityCode: viewFocus.entityCode || context?.entityCode,
            entityId: viewFocus.entityId || context?.entityId,
            view: {
              activity: viewFocus.activity,
              kind: viewFocus.kind,
              label: viewFocus.label,
              summary: viewFocus.summary,
              id: viewFocus.id,
              snapshot: livePage || viewFocus.snapshot,
            },
          }
        : livePage
          ? {
              view: {
                kind: 'page',
                label: context?.page || 'Page',
                snapshot: livePage,
              },
            }
          : {}),
      ...(activeDesigner
        ? {
            page: context?.page ?? `${activeDesigner.kind} designer`,
            domainCode: activeDesigner.domainCode,
            entityCode: activeDesigner.sampleEntityCode,
          }
        : viewFocus
          ? { page: [viewFocus.label, viewFocus.summary].filter(Boolean).join(' · ') }
          : {}),
    }),
    [context, pathname, effectiveToolContext, activeDesigner, viewFocus, livePage, asOfDate, knowledgeDate, pinnedDates, designerSkill]
  );

  /** Draft the assistant should iterate on, when a designer is open. */
  const designerDraft = activeDesigner?.draft;

  // A reply is aligned to the top of the thread so the answer can be read from
  // its first line. Sending still moves to the bottom, where the question and
  // the typing indicator are.
  const messageCountRef = useRef(0);
  const wasLoadingRef = useRef(false);
  useEffect(() => {
    const box = messagesBoxRef.current;
    const count = messages.length;
    const grewByOne = count === messageCountRef.current + 1;
    const finished = wasLoadingRef.current && !isLoading;
    messageCountRef.current = count;
    wasLoadingRef.current = isLoading;
    if (!box) return;

    const last = messages[count - 1];
    const row = responseRowRef.current;
    if (finished && grewByOne && last?.role === 'model' && row) {
      const boxRect = box.getBoundingClientRect();
      const style = getComputedStyle(box);
      const inset = (parseFloat(style.borderTopWidth) || 0) + (parseFloat(style.paddingTop) || 0);
      const top = box.scrollTop + (row.getBoundingClientRect().top - boxRect.top) - inset;
      box.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
      return;
    }

    if (isLoading || finished) {
      box.scrollTo({ top: box.scrollHeight, behavior: 'smooth' });
    }
  }, [messages, isLoading]);

  // A row of an answer's table that is the selected row is tinted, as the page tags it "In chat".
  useLayoutEffect(() => {
    const box = messagesBoxRef.current;
    if (!box) return;
    const name = selection?.label.split(' · ').map((part) => part.trim()).filter((part) => part.length > 2).pop()?.toLowerCase() ?? null;
    box.querySelectorAll<HTMLTableRowElement>('.chat-answer-table tbody tr').forEach((row) => {
      const on = !!name && Array.from(row.cells).some((cellNode) => (cellNode.textContent || '').trim().toLowerCase() === name);
      row.classList.toggle('is-selected', on);
    });
  }, [messages, selection]);

  // The width choice is saved in this browser. Read it after mount so the server
  // render and the first client render agree.
  useEffect(() => {
    if (fullScreen) return;
    if (readChatWide()) setChatWide(true);
  }, [fullScreen, setChatWide]);

  useEffect(() => {
    if (!isOpen || fullScreen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setChatOpen(false);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [isOpen, fullScreen, setChatOpen]);

  // Put the caret in the box as soon as the conversation is on screen, so typing
  // starts immediately. Skip when sources cover the conversation.
  useEffect(() => {
    if (!isOpen || inspectOpen) {
      const field = inputRef.current;
      if (inspectOpen && field && field === document.activeElement) field.blur();
      return;
    }
    const field = inputRef.current;
    if (!field || field.disabled) return;
    const placeCaret = () => {
      const end = field.value.length;
      field.focus({ preventScroll: true });
      field.setSelectionRange(end, end);
    };
    const opener = document.activeElement;
    placeCaret();
    // The dock animates open from zero width. If the first focus did not take,
    // try again once the box has width, unless focus has moved on purpose.
    const dock = field.closest('.chat-popout');
    const onDone = (event: Event) => {
      const transition = event as TransitionEvent;
      if (transition.target !== dock || transition.propertyName !== 'width') return;
      if (document.activeElement === field) return;
      if (document.activeElement !== opener && document.activeElement !== document.body) return;
      placeCaret();
    };
    dock?.addEventListener('transitionend', onDone);
    return () => dock?.removeEventListener('transitionend', onDone);
  }, [isOpen, inspectOpen]);

  const refreshConversations = useCallback(async () => {
    try {
      setConversations(await listConversations());
      setHistoryError(null);
    } catch (error) {
      setHistoryError(error instanceof Error ? error.message : 'Could not load history');
    }
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    refreshConversations();
  }, [isOpen, refreshConversations]);

  const patchStaged = (localId: string, update: Partial<StagedAttachment>) =>
    setStaged((prev) => prev.map((s) => (s.localId === localId ? { ...s, ...update } : s)));

  /** Sets the active thread and keeps the ref that uploads read in sync. */
  const setThreadId = useCallback((id: string | null) => {
    conversationIdRef.current = id;
    setConversationId(id);
  }, []);

  /** Accepts files from the picker, drag/drop or paste and uploads them immediately. */
  const acceptFiles = useCallback(
    async (files: File[]) => {
      if (!files.length) return;
      const room = MAX_ATTACHMENTS_PER_TURN - staged.length;
      if (room <= 0) {
        setHistoryError(`A message can carry at most ${MAX_ATTACHMENTS_PER_TURN} attachments`);
        return;
      }

      const accepted = files.slice(0, room);
      const skipped: string[] = files
        .slice(room)
        .map((f) => `"${f.name}" (over the per-message limit)`);

      const fresh: StagedAttachment[] = [];
      for (const file of accepted) {
        if (file.size > MAX_ATTACHMENT_BYTES) {
          skipped.push(`"${file.name}" (larger than ${formatBytes(MAX_ATTACHMENT_BYTES)})`);
          continue;
        }
        fresh.push({
          localId: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
          file,
          uploadedId: null,
          previewUrl: file.type.startsWith('image/') ? URL.createObjectURL(file) : null,
          error: null,
          uploading: true,
        });
      }

      setHistoryError(skipped.length ? `Skipped ${skipped.join(', ')}` : null);
      if (!fresh.length) return;

      setStaged((prev) => [...prev, ...fresh]);

      // Upload the first file on its own so it can establish the thread, then run
      // the remainder in parallel against that same thread. Firing the whole batch
      // at once used to create a second thread and silently strand half the files:
      // the send only carries the ids staged on the thread it knows about.
      let threadId = conversationIdRef.current;
      try {
        const first = await uploadAttachment(fresh[0].file, threadId);
        threadId = first.conversationId;
        if (threadId !== conversationIdRef.current) setThreadId(threadId);
        patchStaged(fresh[0].localId, { uploadedId: first.attachment.id, uploading: false });
      } catch (error) {
        patchStaged(fresh[0].localId, {
          uploading: false,
          error: error instanceof Error ? error.message : 'Upload failed',
        });
      }

      await Promise.all(
        fresh.slice(1).map(async (item) => {
          try {
            const { attachment } = await uploadAttachment(item.file, threadId);
            patchStaged(item.localId, { uploadedId: attachment.id, uploading: false });
          } catch (error) {
            patchStaged(item.localId, {
              uploading: false,
              error: error instanceof Error ? error.message : 'Upload failed',
            });
          }
        })
      );
    },
    [staged.length, setThreadId]
  );

  const removeStaged = (localId: string) => {
    setStaged((prev) => {
      const target = prev.find((s) => s.localId === localId);
      if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((s) => s.localId !== localId);
    });
  };

  const handleSend = async () => {
    const ready = staged.filter((s) => s.uploadedId);
    if ((!input.trim() && !ready.length) || isLoading || staged.some((s) => s.uploading)) return;

    // Each @ pick still in the text is sent as a token the assistant is told to research.
    const encoded = encodeMentions(input, mentions);
    const userMessage: PanelMessage = {
      role: 'user',
      text: encoded.text,
      timestamp: Date.now(),
      attachments: ready.map((s) => ({
        id: s.uploadedId ?? undefined,
        file_name: s.file.name,
        mime_type: s.file.type,
        previewUrl: s.previewUrl,
      })),
    };

    const sentAttachmentIds = ready.map((s) => s.uploadedId!).filter(Boolean);

    setMessages((prev) => [...prev, userMessage]);
    setInput('');
    setMentions([]);
    setMentionQuery(null);
    // Hand ownership of the previews to the message list; don't revoke them.
    setStaged([]);
    setIsLoading(true);
    const startedAt = Date.now();
    let steps: ChatProgressStep[] = [];
    setWorking({ steps, startedAt });

    try {
      const response = await sendGeminiMessage([...messages, userMessage], {
        ...requestContext,
        // Read at send time: switching tabs changes only the query, not the path.
        openTab: new URLSearchParams(window.location.search).get('tab') || undefined,
        conversationId: conversationId ?? undefined,
        attachmentIds: sentAttachmentIds,
        designerDraft,
        skill: designerSkill,
        skillState: skillStateRef.current,
      }, (event) => {
        steps = applyProgress(steps, event);
        setWorking({ steps, startedAt });
      });

      skillStateRef.current = response.skillState ?? null;
      setSkillView(response.skill ?? null);

      setMessages((prev) => [
        ...prev,
        {
          role: 'model',
          text: response.text,
          timestamp: Date.now(),
          proposals: extractProposals(response.text),
          usage: response.usage,
          heldActions: response.heldActions,
          progress: steps,
          workedMs: Date.now() - startedAt,
        },
      ]);

      if (response.conversationId) {
        setThreadId(response.conversationId);
        await refreshConversations();
      }
    } catch (error) {
      setMessages((prev) => [
        ...prev,
        {
          role: 'model',
          text: `Sorry, I encountered an error: ${error instanceof Error ? error.message : 'Unknown error'}`,
          timestamp: Date.now(),
          progress: steps,
          workedMs: Date.now() - startedAt,
        },
      ]);
    } finally {
      setIsLoading(false);
      setWorking(null);
    }
  };

  const openConversation = async (id: string) => {
    if (isLoading) return;
    setIsLoading(true);
    try {
      const { conversation, messages: stored } = await fetchConversation(id);
      setThreadId(conversation.id);
      setMessages(
        stored.map((m) => ({
          role: m.role,
          text: m.content,
          timestamp: new Date(m.created_at).getTime(),
          attachments: (m.attachments ?? []).map((a) => ({
            id: a.id,
            file_name: a.file_name,
            mime_type: a.mime_type,
          })),
          proposals: m.role === 'model' ? extractProposals(m.content) : undefined,
        }))
      );
      setShowHistory(false);
      setHistoryError(null);
      setSkillView(viewFromStored(conversation.skill_state));
      skillStateRef.current = conversation.skill_state ?? null;
    } catch (error) {
      setHistoryError(error instanceof Error ? error.message : 'Could not open conversation');
    } finally {
      setIsLoading(false);
    }
  };

  const startNewChat = () => {
    if (isLoading) return;
    setThreadId(null);
    setMessages([]);
    setShowHistory(false);
    setHistoryError(null);
    setEditingId(null);
    setConfirmingDeleteId(null);
    setStaged([]);
    setInput('');
    setMentions([]);
    setMentionQuery(null);
    setSkillView(null);
    skillStateRef.current = null;
  };

  // Each Ask Assistant starts its own conversation about the value or row picked,
  // so its context is not mixed into an earlier thread.
  const startedForRef = useRef<number | null>(null);
  useEffect(() => {
    const started = chatSelection?.startedAt ?? null;
    if (started == null || started === startedForRef.current) return;
    startedForRef.current = started;
    if (isLoading) return;
    startNewChat();
    inputRef.current?.focus({ preventScroll: true });
    // startNewChat reads only setters; it runs once per pick.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chatSelection?.startedAt]);

  // A question asked from elsewhere in the app (the home page composer) is put
  // in the box and sent once, as if it had been typed here.
  const sendDraftRef = useRef(false);
  useEffect(() => {
    if (!isOpen || !chatDraft) return;
    setInput(chatDraft);
    sendDraftRef.current = true;
    clearChatDraft();
  }, [isOpen, chatDraft, clearChatDraft]);
  useEffect(() => {
    if (!sendDraftRef.current || !input.trim() || isLoading) return;
    sendDraftRef.current = false;
    void handleSend();
    // handleSend reads the input this effect waits for.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [input, isLoading]);

  const beginRename = (conversation: ChatConversation) => {
    setConfirmingDeleteId(null);
    setEditingId(conversation.id);
    setEditingTitle(conversation.title);
  };

  const commitRename = async () => {
    const id = editingId;
    const title = editingTitle.trim();
    setEditingId(null);
    if (!id || !title) return;
    const current = conversations.find((c) => c.id === id);
    if (current && current.title === title) return;
    try {
      await renameConversation(id, title);
      await refreshConversations();
    } catch (error) {
      setHistoryError(error instanceof Error ? error.message : 'Could not rename chat');
    }
  };

  const handleDelete = async (id: string) => {
    setConfirmingDeleteId(null);
    try {
      await deleteConversation(id);
      if (id === conversationId) {
        setThreadId(null);
        setMessages([]);
      }
      await refreshConversations();
    } catch (error) {
      setHistoryError(error instanceof Error ? error.message : 'Could not delete chat');
    }
  };

  /** Opens, narrows or closes the @ list from the text and caret. */
  const readMentionQuery = (field: HTMLTextAreaElement) => {
    const caret = field.selectionStart === field.selectionEnd ? field.selectionStart : -1;
    const open = caret < 0 ? null : activeMentionQuery(field.value, caret);
    if (!open || open.start !== dismissedMentionRef.current) dismissedMentionRef.current = null;
    // The caret just past a pick, "@Acme Fund |", is not a new search.
    const onPick = open && mentions.some((m) => field.value.startsWith(`@${m.label}`, open.start));
    setMentionQuery(onPick || dismissedMentionRef.current != null ? null : open);
  };

  const changeInput = (field: HTMLTextAreaElement) => {
    setInput(field.value);
    setMentions((prev) => mentionsStillInText(field.value, prev));
    readMentionQuery(field);
  };

  /** Puts @Label in place of the typed @query and keeps the pick for sending. */
  const pickMention = useCallback((picked: ChatMention) => {
    const field = inputRef.current;
    const open = mentionQuery;
    if (!field || !open) return;
    const already = mentions.find((m) => m.kind === picked.kind && m.id === picked.id);
    // Two different picks with the same name are told apart by their type.
    const clash = !already && mentions.some((m) => m.label === picked.label);
    const mention = already ?? (clash ? { ...picked, label: `${picked.label} (${picked.domainName || MENTION_KIND_LABEL[picked.kind]})` } : picked);
    // The typed "@query" is replaced by its own length, not up to wherever the caret is.
    const end = Math.min(open.start + 1 + open.query.length, input.length);
    const insert = `@${mention.label} `;
    setInput(`${input.slice(0, open.start)}${insert}${input.slice(end).replace(/^ /, '')}`);
    if (!already) setMentions((prev) => [...prev, mention]);
    setMentionQuery(null);
    pendingCaretRef.current = open.start + insert.length;
  }, [input, mentionQuery, mentions]);

  // Put the caret after a pick as soon as the new text is in the box, before the next key.
  useLayoutEffect(() => {
    const at = pendingCaretRef.current;
    const field = inputRef.current;
    if (at == null || !field) return;
    pendingCaretRef.current = null;
    field.focus({ preventScroll: true });
    field.setSelectionRange(at, at);
  }, [input]);

  const removeMention = (mention: ChatMention) => {
    const needle = `@${mention.label}`;
    setInput((prev) => prev.split(`${needle} `).join('').split(needle).join(''));
    setMentions((prev) => prev.filter((m) => m !== mention));
    inputRef.current?.focus({ preventScroll: true });
  };

  const handleKeyPress = (e: React.KeyboardEvent) => {
    if (mentionQuery && mentionPickerRef.current?.handleKey(e)) return;
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  const copyMessage = async (index: number, text: string) => {
    const value = text.trim();
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      return;
    }
    setCopiedIndex(index);
    if (copiedTimer.current != null) window.clearTimeout(copiedTimer.current);
    copiedTimer.current = window.setTimeout(() => {
      copiedTimer.current = null;
      setCopiedIndex((current) => (current === index ? null : current));
    }, 1500);
  };

  const handlePaste = (e: React.ClipboardEvent) => {
    const files = Array.from(e.clipboardData?.files || []);
    if (files.length) {
      e.preventDefault();
      void acceptFiles(files);
    }
  };

  /** Hands a proposal to the open designer and marks it applied in the thread. */
  const applyProposal = (key: string, proposal: Record<string, any>) => {
    if (!activeDesigner) return;
    applyProposalToDesigner(proposal);
    setAppliedProposals((prev) => ({ ...prev, [key]: true }));
  };

  /** Runs an outside change the person confirmed. Once started it cannot be pressed again. */
  const confirmHeld = async (held: HeldActionView) => {
    if (heldStates[held.id]) return;
    setHeldStates((prev) => ({ ...prev, [held.id]: { status: 'running' } }));
    try {
      const result = await confirmHeldAction(held.token, conversationId);
      setHeldStates((prev) => ({ ...prev, [held.id]: { status: result.ok ? 'done' : 'failed', text: result.text } }));
      if (result.ok) noteChangeConfirmed();
    } catch (error) {
      setHeldStates((prev) => ({ ...prev, [held.id]: { status: 'failed', text: error instanceof Error ? error.message : 'The change could not be run.' } }));
    }
  };

  const readyAttachments = staged.filter((s) => s.uploadedId);
  const canSend =
    (input.trim().length > 0 || readyAttachments.length > 0) &&
    !isLoading &&
    !staged.some((s) => s.uploading);

  // Sources and "How this is worked out" open at the standard chat width, even when
  // the conversation is widened; closing them returns to the widened chat.
  return (
    <aside
      className={`chat-popout ${isOpen ? 'open' : ''}${fullScreen ? ' chat-full' : ''}${chatWide && !fullScreen && !inspectOpen ? ' chat-wide' : ''}${inspectOpen ? ' has-inspect' : ''}`}
      aria-hidden={!isOpen}
      inert={!isOpen}
      aria-label="tapestr.ai assistant"
    >
      <div className="chat-pane" inert={inspectOpen ? true : undefined} aria-hidden={inspectOpen}>
      {/* Header: the panel's name and the page it reads, in the app's light style. */}
      <div className="chat-header">
        <div className="chat-header-title" title={screenLabel}>
          <span className="chat-header-name">Assistant</span>
          {pageName && (livePage ? (
            <button
              type="button"
              className="chat-page-tag is-toggle"
              onClick={() => setShowPageData((v) => !v)}
              aria-expanded={showPageData}
              aria-controls="chat-page-data"
              title={showPageData ? 'Hide what the assistant reads on this page' : 'Show what the assistant reads on this page'}
            >
              {pageName}
            </button>
          ) : (
            <span className="chat-page-tag">{pageName}</span>
          ))}
        </div>
        <div className="chat-header-actions">
          <button
            className="chat-icon-btn"
            onClick={() => setShowHistory((v) => !v)}
            title="Chat history"
            aria-label="Chat history"
            aria-expanded={showHistory}
          >
            <ChatGlyph name="history" />
          </button>
          <button className="chat-icon-btn" onClick={startNewChat} title="New chat" aria-label="New chat">
            <ChatGlyph name="plus" />
          </button>
          {!fullScreen && (
            <button
              className="chat-icon-btn chat-width-btn"
              onClick={() => setChatWide(!chatWide)}
              title={chatWide ? 'Narrow the assistant' : 'Widen the assistant'}
              aria-label={chatWide ? 'Narrow the assistant' : 'Widen the assistant'}
              aria-pressed={chatWide}
            >
              <ChatGlyph name={chatWide ? 'shrink' : 'expand'} />
            </button>
          )}
          {/* On a wide screen the top bar's assistant button, right above, closes the panel. */}
          {!fullScreen && (
            <button
              className="chat-icon-btn chat-close-btn"
              onClick={() => setChatOpen(false)}
              title="Close"
              aria-label="Close chat"
            >
              <ChatGlyph name="close" />
            </button>
          )}
        </div>
      </div>

      {/* Closed until the page chip in the header is clicked. */}
      {livePage && showPageData && (
        <div className="chat-page-json" id="chat-page-data">
          <div className="chat-page-json-head">
            <span>Page data</span>
            <small>{[viewFocus?.label, viewFocus?.summary].filter(Boolean).join(' · ') || context?.page}</small>
            <button className="chat-history-close" onClick={() => setShowPageData(false)} aria-label="Hide page data">
              <ChatGlyph name="close" size={14} />
            </button>
          </div>
          <pre>{JSON.stringify(livePage, null, 2)}</pre>
        </div>
      )}

      {skillView && (
        <div className="chat-skill" aria-live="polite">
          <div className="chat-skill-kicker">
            {skillView.name} · {skillView.phaseLabel} · {skillView.decidedCount}/{skillView.requiredCount}
          </div>
          {skillView.open && (
            <div className="chat-skill-open">
              {skillView.open.status === 'ambiguous' ? 'Needs a choice' : 'Still open'}: {skillView.open.label}
            </div>
          )}
          {skillView.decided.length > 0 && (
            <div className="chat-skill-decided">
              {skillView.decided.map((item) => (
                <span key={item.label} title={item.value}>{item.label}</span>
              ))}
            </div>
          )}
        </div>
      )}

      {showHistory && (
        <div className="chat-history">
          <div className="chat-history-head">
            <span>Your chats</span>
            <button className="chat-history-close" onClick={() => setShowHistory(false)} aria-label="Hide history">
              <ChatGlyph name="close" size={14} />
            </button>
          </div>
          {historyError && <div className="chat-history-error">{historyError}</div>}
          {conversations.length === 0 && !historyError && (
            <div className="chat-history-empty">No saved chats yet. Ask something to start one.</div>
          )}
          <ul className="chat-history-list">
            {conversations.map((c) => (
              <li key={c.id} className={`chat-history-item ${c.id === conversationId ? 'active' : ''}`}>
                {editingId === c.id ? (
                  <form
                    className="chat-history-rename"
                    onSubmit={(e) => {
                      e.preventDefault();
                      commitRename();
                    }}
                  >
                    <input
                      autoFocus
                      value={editingTitle}
                      onChange={(e) => setEditingTitle(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Escape') setEditingId(null);
                      }}
                      aria-label="Chat title"
                      maxLength={200}
                    />
                    <button type="submit" title="Save" aria-label="Save title"><ChatGlyph name="check" size={14} /></button>
                    <button type="button" onClick={() => setEditingId(null)} title="Cancel" aria-label="Cancel rename"><ChatGlyph name="close" size={14} /></button>
                  </form>
                ) : confirmingDeleteId === c.id ? (
                  <div className="chat-history-confirm">
                    <span>Delete this chat?</span>
                    <button type="button" className="danger" onClick={() => handleDelete(c.id)}>Delete</button>
                    <button type="button" onClick={() => setConfirmingDeleteId(null)}>Cancel</button>
                  </div>
                ) : (
                  <>
                    <button className="chat-history-open" onClick={() => openConversation(c.id)}>
                      <span className="chat-history-title">{c.title}</span>
                      <span className="chat-history-meta">
                        {c.message_count} {c.message_count === 1 ? 'message' : 'messages'}
                        {c.last_message_at ? ` · ${new Date(c.last_message_at).toLocaleDateString()}` : ''}
                      </span>
                    </button>
                    <div className="chat-history-tools">
                      <button onClick={() => beginRename(c)} title="Rename" aria-label={`Rename ${c.title}`}><ChatGlyph name="edit" size={14} /></button>
                      <button
                        onClick={() => {
                          setEditingId(null);
                          setConfirmingDeleteId(c.id);
                        }}
                        title="Delete"
                        aria-label={`Delete ${c.title}`}
                      >
                        <ChatGlyph name="trash" size={14} />
                      </button>
                    </div>
                  </>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Messages */}
      <div
        ref={messagesBoxRef}
        className={`chat-messages ${dragActive ? 'drag-active' : ''}`}
        // A citation or record link in an answer opens in the app; the chat stays open.
        onClick={(e) => {
          // "Show in grid" asks the open page to scroll to the row it names.
          const show = (e.target as Element | null)?.closest?.('[data-show-row]')?.getAttribute('data-show-row');
          if (show) {
            e.preventDefault();
            showRowInPage(show);
            return;
          }
          followInternalLink(e, onInternalLink || ((href) => router.push(href)));
        }}
        onDragOver={(e) => {
          e.preventDefault();
          setDragActive(true);
        }}
        onDragLeave={() => setDragActive(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragActive(false);
          void acceptFiles(Array.from(e.dataTransfer?.files || []));
        }}
      >
        {dragActive && <div className="chat-dropzone">Drop files to attach</div>}
        {messages.length === 0 && (
          <div className="chat-empty">
            {activeDesigner || (skillView && guidedSkill) ? (
              <>
                <h3 className="chat-empty-title">{activeDesigner ? `Design with ${pageName}` : guidedSkill?.name}</h3>
                <p className="chat-empty-summary">
                  {guidedSkill?.intro}
                  {activeDesigner ? ' I will check the real data model before proposing anything you can apply.' : ''}
                </p>
              </>
            ) : (
              <>
                <h3 className="chat-empty-title">Ask about {selection?.summary ? selection.label : pageName || 'tapestr.ai'}</h3>
                <p className="chat-empty-summary">{pageSummary}</p>
                {suggestions.length > 0 && (
                  <div className="chat-suggest" role="group" aria-labelledby="chat-suggest-label">
                    <div className="chat-suggest-label" id="chat-suggest-label">Suggested</div>
                    {suggestions.map((question) => (
                      <button
                        key={question}
                        type="button"
                        className="chat-suggest-item"
                        disabled={isLoading}
                        onClick={() => {
                          setInput(question);
                          sendDraftRef.current = true;
                        }}
                      >
                        {question}
                      </button>
                    ))}
                  </div>
                )}
                {!selection?.summary && (
                  <p className="chat-empty-tip">
                    Tip: right-click any value and choose <b>Ask Assistant</b> to bring it here.
                  </p>
                )}
              </>
            )}
            {conversations.length > 0 && (
              <button type="button" className="chat-empty-history" onClick={() => setShowHistory(true)}>
                Review previous chats ({conversations.length})
              </button>
            )}
          </div>
        )}
        {messages.map((msg, idx) => {
          const structured = msg.role === 'model' && msg.text.includes('```answer');
          const latestResponse = msg.role === 'model' && idx === messages.length - 1;
          return (
          <div
            key={idx}
            ref={latestResponse ? responseRowRef : undefined}
            className={`chat-row ${msg.role === 'user' ? 'user' : 'model'}${structured ? ' has-answer' : ''}`}
          >
            <div className="chat-row-body">
              {msg.role === 'user' && <span className="chat-row-who">You</span>}
              {msg.attachments && msg.attachments.length > 0 && (
                <div className="chat-bubble-attachments">
                  {msg.attachments.map((a, ai) => (
                    <a
                      key={ai}
                      className="chat-attachment-chip"
                      href={a.id ? attachmentUrl(a.id) : a.previewUrl ?? undefined}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {a.previewUrl || isImage(a.mime_type) ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={a.previewUrl ?? attachmentUrl(a.id!)} alt={a.file_name} />
                      ) : (
                        <ChatGlyph name="file" size={16} />
                      )}
                      <span className="chat-attachment-name">{a.file_name}</span>
                    </a>
                  ))}
                </div>
              )}
              {msg.role === 'model' && msg.progress && msg.progress.length > 0 && (
                <ChatWorked steps={msg.progress} ms={msg.workedMs ?? 0} />
              )}
              {(msg.text || !msg.attachments?.length) && (
                <div className="chat-bubble">
                  {msg.role === 'user' && msg.text.trim() && (
                    <button
                      type="button"
                      className="btn btn-sm chat-copy"
                      aria-label={copiedIndex === idx ? 'Copied' : 'Copy message'}
                      onClick={() => { void copyMessage(idx, msg.role === 'user' ? mentionPlainText(msg.text) : msg.text); }}
                    >
                      {copiedIndex === idx ? 'Copied' : 'Copy'}
                    </button>
                  )}
                  {msg.role === 'user' ? (
                    splitMentions(msg.text).map((part, pi) => (
                      part.kind === 'text' ? (
                        <span key={pi}>{part.text}</span>
                      ) : (
                        <span
                          key={pi}
                          className={`chat-mention-pill is-${part.mention.kind}`}
                          title={[MENTION_KIND_LABEL[part.mention.kind], part.mention.domainName, part.mention.kind === 'attribute' ? part.mention.id : part.mention.detail].filter(Boolean).join(' · ')}
                        >
                          @{part.mention.label}
                        </span>
                      )
                    ))
                  ) : (
                    <div
                      className="markdown-content"
                      dangerouslySetInnerHTML={{ __html: markdownToHtml(withoutProposals(msg.text)) }}
                    />
                  )}
                </div>
              )}
              {msg.role === 'model' && (() => {
                const questions = parseChatMessageQuestions(msg.text);
                if (questions.length === 0) return null;
                const isLatest = idx === messages.length - 1;
                return (
                  <ChatQuestionChoices
                    key={`${conversationId ?? 'new'}-${idx}`}
                    questions={questions}
                    disabled={!isLatest || isLoading}
                    onAnswer={(answer) => {
                      if (isLoading) return;
                      setInput(answer);
                      sendDraftRef.current = true;
                    }}
                  />
                );
              })()}
              {msg.role === 'model' && idx === messages.length - 1 && !isLoading && (() => {
                const followUps = parseChatMessageFollowUps(msg.text);
                if (followUps.length === 0 || parseChatMessageQuestions(msg.text).length > 0) return null;
                return (
                  <div className="chat-followups" role="group" aria-label="Ask next">
                    {followUps.map((question) => (
                      <button
                        key={question}
                        type="button"
                        className="chat-followup"
                        onClick={() => {
                          setInput(question);
                          sendDraftRef.current = true;
                        }}
                      >
                        {question}
                      </button>
                    ))}
                  </div>
                );
              })()}
              {msg.role === 'model' && msg.usage && msg.usage.calls > 0 && (
                <div style={{ fontSize: 11, color: 'var(--ink-4)', marginTop: 4 }}>
                  {msg.usage.totalTokens.toLocaleString('en-US')} tokens
                  {msg.usage.thinkingTokens > 0 ? ` · ${msg.usage.thinkingTokens.toLocaleString('en-US')} thinking` : ''}
                  {' · '}
                  {msg.usage.costUsd > 0 && msg.usage.costUsd < 0.01
                    ? `$${msg.usage.costUsd.toFixed(4)}`
                    : msg.usage.costUsd.toLocaleString('en-US', { style: 'currency', currency: 'USD' })}
                  {msg.usage.audits.some((audit) => audit.thinking) && (
                    <details style={{ marginTop: 4 }}>
                      <summary style={{ cursor: 'pointer' }}>Thinking</summary>
                      {msg.usage.audits.filter((audit) => audit.thinking).map((audit, auditIndex) => (
                        <pre key={audit.id ?? auditIndex} style={{ whiteSpace: 'pre-wrap', margin: '6px 0 0', fontSize: 11, color: 'var(--ink-3)' }}>{audit.thinking}</pre>
                      ))}
                    </details>
                  )}
                </div>
              )}
              {msg.proposals?.map((p, pi) => (
                <div key={pi} className="chat-proposal">
                  <div className="chat-proposal-head">
                    {p.value.dashboardName || p.value.narrativeName || p.value.experienceName
                      ? `Draft: ${p.value.dashboardName || p.value.narrativeName || p.value.experienceName}`
                      : `Proposed changes: ${Object.keys(p.value).join(', ')}`}
                  </div>
                  {pi === msg.proposals!.length - 1 && (
                    <ChatDraftPreview
                      key={`${conversationId ?? 'new'}-${idx}`}
                      design={designAt(idx)}
                      sampleEntity={skillStateRef.current?.slots?.sample?.value ?? null}
                      asOfDate={asOfDate}
                      startOpen={idx === lastProposalIndex}
                    />
                  )}
                  <details>
                    <summary>View definition</summary>
                    <pre>{p.raw}</pre>
                  </details>
                  <button
                    className="btn btn-primary btn-sm"
                    disabled={appliedProposals[`${idx}-${pi}`] || !activeDesigner}
                    title={activeDesigner ? 'Apply to the open draft' : 'Open a report designer to apply this'}
                    onClick={() => applyProposal(`${idx}-${pi}`, p.value)}
                  >
                    {appliedProposals[`${idx}-${pi}`] ? 'Applied ✓' : 'Apply to draft'}
                  </button>
                  {!activeDesigner && (
                    <div className="chat-proposal-hint">
                      Open a dashboard or narrative to apply this proposal.
                    </div>
                  )}
                </div>
              ))}
              {msg.heldActions?.map((held) => {
                const state = heldStates[held.id];
                const change = changeSummary(held);
                return (
                  <div key={held.id} className="chat-proposal chat-change">
                    <div className="chat-change-title">{change.title}</div>
                    {change.items.map((item, itemIndex) => (
                      <section key={itemIndex} className="chat-change-item">
                        {item.heading && <div className="chat-change-heading">{item.heading}</div>}
                        <dl>
                          {item.facts.map((fact, factIndex) => (
                            <div key={factIndex}>
                              <dt>{fact.label}</dt>
                              <dd>{fact.value}</dd>
                            </div>
                          ))}
                        </dl>
                      </section>
                    ))}
                    {change.warnings?.map((warning, warningIndex) => (
                      <div key={warningIndex} className="chat-change-warning">{warning}</div>
                    ))}
                    <details>
                      <summary>Technical details</summary>
                      <pre>{JSON.stringify(held.args, null, 2)}</pre>
                    </details>
                    {!state && (
                      <div style={{ display: 'flex', gap: 8 }}>
                        <button className="btn btn-primary btn-sm" onClick={() => { void confirmHeld(held); }}>
                          Confirm
                        </button>
                        <button
                          className="btn btn-sm"
                          onClick={() => setHeldStates((prev) => ({ ...prev, [held.id]: { status: 'declined' } }))}
                        >
                          Decline
                        </button>
                      </div>
                    )}
                    {state?.status === 'running' && <div className="chat-proposal-hint">Running…</div>}
                    {state?.status === 'declined' && <div className="chat-proposal-hint">Declined. Nothing was sent.</div>}
                    {(state?.status === 'done' || state?.status === 'failed') && (
                      <div
                        className={`chat-change-result markdown-content${state.status === 'failed' ? ' failed' : ''}`}
                        dangerouslySetInnerHTML={{ __html: markdownToHtml(state.text || '') }}
                      />
                    )}
                    {!state && (
                      <div className="chat-proposal-hint">
                        Nothing changes unless you press Confirm, before{' '}
                        {new Date(held.expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.
                      </div>
                    )}
                  </div>
                );
              })}
              <div className="chat-timestamp">
                {new Date(msg.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                {/* An answer's Copy sits on its time line, so it never covers the answer. */}
                {msg.role === 'model' && msg.text.trim() && (
                  <button
                    type="button"
                    className="btn btn-sm chat-copy"
                    aria-label={copiedIndex === idx ? 'Copied' : 'Copy message'}
                    onClick={() => { void copyMessage(idx, msg.text); }}
                  >
                    {copiedIndex === idx ? 'Copied' : 'Copy'}
                  </button>
                )}
              </div>
            </div>
          </div>
          );
        })}
        {isLoading && (
          <div className="chat-row model">
            <div className="chat-row-body">
              {working ? (
                <ChatWorking steps={working.steps} startedAt={working.startedAt} />
              ) : (
                <div className="chat-typing">
                  <span />
                  <span />
                  <span />
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Staged attachments */}
      {staged.length > 0 && (
        <div className="chat-staged">
          {staged.map((s) => (
            <div key={s.localId} className={`chat-staged-item ${s.error ? 'error' : ''}`}>
              {s.previewUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={s.previewUrl} alt="" />
              ) : (
                <ChatGlyph name="file" size={16} />
              )}
              <div className="chat-staged-meta">
                <span className="chat-staged-name" title={s.file.name}>{s.file.name}</span>
                <span className="chat-staged-sub">
                  {s.uploading ? 'Uploading…' : s.error ? s.error : formatBytes(s.file.size)}
                </span>
              </div>
              <button onClick={() => removeStaged(s.localId)} title="Remove" aria-label={`Remove ${s.file.name}`}>
                <ChatGlyph name="close" size={14} />
              </button>
            </div>
          ))}
        </div>
      )}

      {historyError && staged.length === 0 && <div className="chat-inline-error">{historyError}</div>}

      <div className="chat-composer">
      {mentionQuery && (
        <ChatMentionPicker
          ref={mentionPickerRef}
          query={mentionQuery.query}
          picked={mentions}
          onPick={pickMention}
          onClose={() => {
            dismissedMentionRef.current = mentionQuery.start;
            setMentionQuery(null);
          }}
        />
      )}
      {mentions.length > 0 && (
        <div className="chat-mentions" aria-label="Named for the assistant to research">
          <span className="chat-mentions-label">Research</span>
          {mentions.map((mention) => (
            <span key={`${mention.kind}:${mention.id}`} className={`chat-mention-chip is-${mention.kind}`}>
              <span className="chat-mention-chip-kind">{MENTION_KIND_LABEL[mention.kind]}</span>
              <span className="chat-mention-chip-name" title={[mention.label, mention.domainName].filter(Boolean).join(' · ')}>{mention.label}</span>
              <button type="button" onClick={() => removeMention(mention)} aria-label={`Remove ${mention.label}`} title="Remove">
                <ChatGlyph name="close" size={12} />
              </button>
            </span>
          ))}
        </div>
      )}

      {selection && (
        <div className="chat-selected" aria-label="Asking about">
          <span className="chat-selected-chip" title={selection.label}>
            <span className="chat-selected-kind">Selected:</span>
            <span className="chat-selected-name">{selection.label}</span>
            <button type="button" onClick={() => setChatSelection(null)} aria-label={`Stop asking about ${selection.label}`} title="Remove">
              <ChatGlyph name="close" size={12} />
            </button>
          </span>
        </div>
      )}

      {/* Input Area */}
      <div className="chat-input-area">
      <div className="chat-input-box">
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept={CHAT_ATTACHMENT_ACCEPT}
          hidden
          onChange={(e) => {
            void acceptFiles(Array.from(e.target.files || []));
            e.target.value = '';
          }}
        />
        <button
          className="chat-attach-btn"
          onClick={() => fileInputRef.current?.click()}
          title="Attach a screenshot or document"
          aria-label="Attach a file"
          disabled={isLoading || staged.length >= MAX_ATTACHMENTS_PER_TURN}
        >
          <ChatGlyph name="attach" />
        </button>
        <textarea
          ref={inputRef}
          className="chat-textarea"
          value={input}
          onChange={(e) => changeInput(e.target)}
          onKeyDown={handleKeyPress}
          onSelect={(e) => readMentionQuery(e.currentTarget)}
          onBlur={() => setMentionQuery(null)}
          aria-autocomplete="list"
          aria-expanded={mentionQuery != null}
          onPaste={handlePaste}
          placeholder={
            guidedSkill?.placeholder ??
            (activeDesigner ? 'Describe the design, or attach a reference…' : selection ? 'Ask about the selected value… @ to name an entity' : 'Ask about this page… @ to name an entity')
          }
          rows={1}
          disabled={isLoading}
        />
        <button
          className="chat-send"
          onClick={handleSend}
          disabled={!canSend}
          title="Send"
          aria-label="Send message"
        >
          {isLoading ? <ChatGlyph name="clock" size={16} /> : <ChatGlyph name="arrow" size={16} />}
        </button>
      </div>
      </div>
      </div>
      </div>
      <AttributeInspectPanel />
    </aside>
  );
}
