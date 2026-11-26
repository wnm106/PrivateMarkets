/**
 * Following an entity from the page it is listed or shown on. The same follows
 * the Assistant page keeps: a followed entity reaches the caller's summary and
 * home page. The queries, and the pure helper the follow icons read.
 */

export interface EntityFollow {
  id: string;
  subjectType: string;
  subjectId: string | null;
}

export const ENTITY_FOLLOWS_QUERY = `query EntityFollows { assistantFollows { id subjectType subjectId } }`;

export const FOLLOW_ENTITY = `
  mutation FollowEntity($input: SaveAssistantFollowInput!) {
    saveAssistantFollow(input: $input) { follow { id subjectType subjectId } errors { message } }
  }
`;

export const UNFOLLOW_ENTITY = `mutation UnfollowEntity($id: ID!) { deleteAssistantFollow(id: $id) { success errors { message } } }`;

/** A quick follow is told in the summary and covers the entity alone, as on the Assistant page. */
export function followInput(entityId: string) {
  return { subjectType: 'ENTITY', subjectId: entityId, delivery: 'DIGEST' };
}

/** The follow that holds each followed entity, by entity id. Feeds and kinds of change are left out. */
export function followsByEntity(follows: readonly EntityFollow[]): Record<string, string> {
  const result: Record<string, string> = {};
  for (const follow of follows) {
    if (follow.subjectType === 'ENTITY' && follow.subjectId) result[follow.subjectId] = follow.id;
  }
  return result;
}
