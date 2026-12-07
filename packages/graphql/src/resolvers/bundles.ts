import { Context } from '../context';
import {
  BundleError,
  addRecord,
  checkDraft,
  discardBundle,
  link,
  listBundles,
  promoteBundle,
  readBundle,
  removeRecord,
  removeValue,
  renameBundle,
  setValue,
  startBundle,
  unlink,
  useRecord,
  type BundleClient,
  type BundleDraft,
} from '../lib/bundle-store';
import { resolveEntityClientId } from './schema-scope';

/**
 * Record bundles (docs/RECORD_BUNDLES.md): a draft of related records, changed a piece at a
 * time and promoted at once. Everything runs as the caller; lib/bundle-store.ts says how.
 */

const db = (context: Context) => context.supabase as unknown as BundleClient;

function failure(error: unknown) {
  if (error instanceof BundleError) return { field: error.field || null, message: error.message, code: error.code };
  const message = error instanceof Error ? error.message : String(error);
  return { field: null, message, code: 'DATABASE_ERROR' };
}

async function answer(work: () => Promise<{ draft: BundleDraft; recordId?: string | null }>) {
  try {
    const { draft, recordId } = await work();
    return { draft, recordId: recordId ?? null, errors: [] };
  } catch (error) {
    return { draft: null, recordId: null, errors: [failure(error)] };
  }
}

const today = () => new Date().toISOString().slice(0, 10);

export const bundleResolvers = {
  Query: {
    bundle: async (_: unknown, { id }: { id: string }, context: Context) => {
      try {
        return await readBundle(db(context), id);
      } catch (error) {
        if (error instanceof BundleError && error.code === 'NOT_FOUND') return null;
        throw error;
      }
    },
    myBundles: async (_: unknown, { all }: { all?: boolean | null }, context: Context) => listBundles(db(context), Boolean(all)),
  },

  BundleDraft: {
    /** The checks a promote runs, without promoting. Read only when asked: the quality check is the slow part. */
    check: async (draft: BundleDraft, { overrideReason }: { overrideReason?: string | null }, context: Context) => {
      const checked = await checkDraft(db(context), draft, overrideReason);
      return {
        conflicts: checked.conflicts,
        requiredParents: checked.parentGaps,
        quality: checked.quality,
        blockedBy: checked.blockedBy,
        ready: checked.blockedBy.length === 0,
      };
    },
  },

  Mutation: {
    startBundle: async (_: unknown, { input }: { input: { clientId?: string | null; title?: string | null; asOfDate?: string | null; anchorEntityId?: string | null } }, context: Context) =>
      answer(async () => {
        const clientId = await resolveEntityClientId(context, input.clientId);
        const draft = await startBundle(db(context), {
          clientId,
          title: input.title,
          asOfDate: String(input.asOfDate || today()).slice(0, 10),
          anchorEntityId: input.anchorEntityId,
        });
        return { draft, recordId: input.anchorEntityId || null };
      }),

    bundleAddRecord: async (_: unknown, args: { bundleId: string; input: { domainCode: string; entityName: string; entityCode?: string | null; templateCode?: string | null; recordId?: string | null } }, context: Context) =>
      answer(() => addRecord(db(context), args.bundleId, args.input)),

    bundleUseRecord: async (_: unknown, args: { bundleId: string; entityId: string }, context: Context) =>
      answer(async () => ({ draft: await useRecord(db(context), args.bundleId, args.entityId), recordId: args.entityId })),

    bundleRemoveRecord: async (_: unknown, args: { bundleId: string; recordId: string }, context: Context) =>
      answer(async () => ({ draft: await removeRecord(db(context), args.bundleId, args.recordId) })),

    bundleSetValue: async (_: unknown, args: { bundleId: string; input: { recordId: string; attributeCode: string; value?: string | null; validFrom?: string | null; sourceCode?: string | null } }, context: Context) =>
      answer(async () => ({ draft: await setValue(db(context), args.bundleId, args.input), recordId: args.input.recordId })),

    bundleRemoveValue: async (_: unknown, args: { bundleId: string; recordId: string; attributeCode: string }, context: Context) =>
      answer(async () => ({ draft: await removeValue(db(context), args.bundleId, args.recordId, args.attributeCode), recordId: args.recordId })),

    bundleLink: async (_: unknown, args: { bundleId: string; input: { relationshipCode: string; parentId: string; childId: string; isPrimary?: boolean | null; validFrom?: string | null } }, context: Context) =>
      answer(async () => ({ draft: await link(db(context), args.bundleId, args.input) })),

    bundleUnlink: async (_: unknown, args: { bundleId: string; input: { relationshipCode: string; parentId: string; childId: string } }, context: Context) =>
      answer(async () => ({ draft: await unlink(db(context), args.bundleId, args.input) })),

    renameBundle: async (_: unknown, args: { bundleId: string; title?: string | null; asOfDate?: string | null }, context: Context) =>
      answer(async () => ({ draft: await renameBundle(db(context), args.bundleId, args) })),

    discardBundle: async (_: unknown, { bundleId }: { bundleId: string }, context: Context) => {
      try {
        await discardBundle(db(context), bundleId);
        return { success: true, errors: [] };
      } catch (error) {
        return { success: false, errors: [failure(error)] };
      }
    },

    promoteBundle: async (_: unknown, args: { bundleId: string; overrideReason?: string | null }, context: Context) => {
      try {
        const { draft, outcome } = await promoteBundle(db(context), args.bundleId, { overrideReason: args.overrideReason, userId: context.user?.id });
        return { draft, outcome, errors: [] };
      } catch (error) {
        return { draft: null, outcome: null, errors: [failure(error)] };
      }
    },
  },
};
