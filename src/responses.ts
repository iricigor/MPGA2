import type { Album, Photo, Uploader, User } from "./store.ts";

/** What members of an album can do with its photos. */
export interface ResponseOptions {
  /** The emoji to choose from. The first is the like. */
  readonly reactions: readonly string[];
  readonly commentLength: number;
}

export interface Reactions {
  /** The reaction of the signed-in person. */
  readonly mine: string | null;
  /** Everybody's, oldest first. The person is absent when nobody recorded a public name. */
  readonly items: readonly { readonly reaction: string; readonly person?: Uploader }[];
}

export interface PhotoComment {
  /** Sorts in the order in which comments were written. */
  readonly id: string;
  readonly text: string;
  readonly createdAt: string;
  readonly editedAt?: string;
  readonly author?: Uploader;
  readonly canEdit: boolean;
  readonly canDelete: boolean;
}

export interface CommentPage {
  readonly items: readonly PhotoComment[];
  readonly cursor: string | null;
}

/** Reactions and comments on one photo. Changes also update the counts of the photo in its album. */
export interface PhotoResponses {
  reactions(albumId: string, photoId: string): Promise<Reactions>;
  /** Replaces the reaction of the signed-in person, or removes it. */
  react(albumId: string, photoId: string, reaction: string | null): Promise<Reactions>;
  /** Oldest first. */
  comments(albumId: string, photoId: string, cursor?: string): Promise<CommentPage>;
  /** Repeating a request with the same ID does not add the comment again. */
  addComment(albumId: string, photoId: string, text: string, requestId: string): Promise<PhotoComment>;
  editComment(albumId: string, photoId: string, commentId: string, text: string): Promise<PhotoComment>;
  deleteComment(albumId: string, photoId: string, commentId: string): Promise<void>;
}

export const responseOptions: ResponseOptions = { reactions: ["❤️", "😂", "😮", "👏", "🎉", "😢"], commentLength: 1000 };

const pageSize = 20;

interface StoredComment {
  readonly id: string;
  readonly requestId: string;
  readonly text: string;
  readonly createdAt: string;
  readonly editedAt?: string;
  readonly author: Uploader;
}

/** Keeps responses in memory, apart from the photos so that they stay while a photo is in the recycle bin. */
export function createResponses(currentUser: User, album: (id: string) => Album, changePhoto: (
  albumId: string, photoId: string, changes: Partial<Photo>) => void) {
  const self: Uploader = { id: currentUser.id, name: currentUser.name, isSelf: true };
  const reactions = new Map<string, readonly { readonly reaction: string; readonly person: Uploader }[]>();
  const comments = new Map<string, readonly StoredComment[]>();
  let written = 0;

  function requirePhoto(albumId: string, photoId: string): void {
    if (!album(albumId).photos.some(({ id }) => id === photoId)) throw new Error("Photo not found.");
  }

  function reactionsOf(photoId: string): Reactions {
    const items = reactions.get(photoId) ?? [];
    return { mine: items.find(({ person }) => person.isSelf)?.reaction ?? null, items };
  }

  function react(albumId: string, photoId: string, reaction: string | null, person = self): Reactions {
    requirePhoto(albumId, photoId);
    const others = (reactions.get(photoId) ?? []).filter((item) => item.person.id !== person.id);
    const items = reaction ? [...others, { reaction, person }] : others;
    reactions.set(photoId, items);
    changePhoto(albumId, photoId, { reactionCount: items.length });
    return reactionsOf(photoId);
  }

  function saveComments(albumId: string, photoId: string, items: readonly StoredComment[]): void {
    comments.set(photoId, items);
    changePhoto(albumId, photoId, { commentCount: items.length });
  }

  function commentOf(albumId: string, { requestId: _, ...comment }: StoredComment): PhotoComment {
    const isAdmin = album(albumId).users.find(({ id }) => id === currentUser.id)?.role === "Admin";
    return { ...comment, canEdit: comment.author.isSelf, canDelete: comment.author.isSelf || isAdmin };
  }

  function cleanText(text: string): string {
    const trimmed = text.trim();
    if (!trimmed || trimmed.length > responseOptions.commentLength) {
      throw new Error(`Enter a comment of up to ${responseOptions.commentLength} characters.`);
    }
    return trimmed;
  }

  function addComment(albumId: string, photoId: string, text: string, requestId: string,
    author = self, createdAt = new Date().toISOString()): PhotoComment {
    requirePhoto(albumId, photoId);
    const items = comments.get(photoId) ?? [];
    const known = items.find((item) => item.requestId === requestId);
    if (known) return commentOf(albumId, known);
    const comment = { id: String(++written).padStart(8, "0"), requestId, text: cleanText(text), createdAt, author };
    saveComments(albumId, photoId, [...items, comment]);
    return commentOf(albumId, comment);
  }

  const responses: PhotoResponses = {
    async reactions(albumId, photoId) {
      requirePhoto(albumId, photoId);
      return reactionsOf(photoId);
    },
    react: async (albumId, photoId, reaction) => react(albumId, photoId, reaction),
    async comments(albumId, photoId, cursor = "") {
      requirePhoto(albumId, photoId);
      const items = (comments.get(photoId) ?? []).filter(({ id }) => id > cursor);
      const page = items.slice(0, pageSize);
      return {
        items: page.map((item) => commentOf(albumId, item)),
        cursor: items.length > page.length ? page[page.length - 1].id : null,
      };
    },
    addComment: async (albumId, photoId, text, requestId) => addComment(albumId, photoId, text, requestId),
    async editComment(albumId, photoId, commentId, text) {
      requirePhoto(albumId, photoId);
      const items = comments.get(photoId) ?? [];
      const comment = items.find(({ id }) => id === commentId);
      if (!comment) throw new Error("This comment was deleted.");
      if (!comment.author.isSelf) throw new Error("You can edit only your own comments.");
      const cleaned = cleanText(text);
      const changed = cleaned === comment.text ? comment : { ...comment, text: cleaned, editedAt: new Date().toISOString() };
      saveComments(albumId, photoId, items.map((item) => item === comment ? changed : item));
      return commentOf(albumId, changed);
    },
    async deleteComment(albumId, photoId, commentId) {
      requirePhoto(albumId, photoId);
      const items = comments.get(photoId) ?? [];
      const comment = items.find(({ id }) => id === commentId);
      if (!comment) return;
      if (!commentOf(albumId, comment).canDelete) throw new Error("Only the author or an album Admin can delete this comment.");
      saveComments(albumId, photoId, items.filter((item) => item !== comment));
    },
  };

  return {
    responses,
    /** Adds what fictional people of the demo said. */
    addSamples(albumId: string, photoId: string, samples: {
      readonly reactions?: readonly (readonly [person: Uploader, reaction: string])[];
      readonly comments?: readonly (readonly [author: Uploader, text: string, createdAt: string])[];
    }): void {
      for (const [person, reaction] of samples.reactions ?? []) react(albumId, photoId, reaction, person);
      for (const [author, text, createdAt] of samples.comments ?? []) {
        addComment(albumId, photoId, text, `sample-${written}`, author, createdAt);
      }
    },
    /** For photos that are deleted permanently. */
    forget(photoIds: readonly string[]): void {
      for (const id of photoIds) {
        reactions.delete(id);
        comments.delete(id);
      }
    },
  };
}
