export const roles = ["Admin", "Contributor", "Reader"] as const;
export type Role = (typeof roles)[number];

export interface User {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly role: Role;
}

export interface Photo {
  readonly id: string;
  readonly name: string;
  readonly url: string;
}

export interface Album {
  readonly id: string;
  readonly title: string;
  readonly photos: readonly Photo[];
}

export type Field = "title" | "name" | "email" | "role";

export class ValidationError extends Error {
  readonly field: Field;

  constructor(field: Field, message: string) {
    super(message);
    this.field = field;
  }
}

export type Store = ReturnType<typeof createStore>;

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function required(field: Field, value: string, message: string): string {
  const trimmed = value.trim();
  if (!trimmed) {
    throw new ValidationError(field, message);
  }
  return trimmed;
}

/** Holds gallery data in memory only; discarding the store discards the data. */
export function createStore(signedInUser: Omit<User, "id">) {
  let lastId = 0;
  const nextId = () => String(++lastId);

  const currentUser: User = { id: nextId(), ...signedInUser };
  let users: User[] = [currentUser];
  let albums: Album[] = [];

  function requireOtherUser(id: string, message: string): void {
    if (id === currentUser.id) {
      throw new ValidationError("role", message);
    }
  }

  return {
    currentUser,

    users: (): readonly User[] => users,

    albums: (): readonly Album[] => albums,

    album: (id: string): Album | undefined =>
      albums.find((album) => album.id === id),

    createAlbum(title: string): Album {
      const album: Album = {
        id: nextId(),
        title: required("title", title, "Enter an album title."),
        photos: [],
      };
      albums = [...albums, album];
      return album;
    },

    addPhotos(albumId: string, photos: readonly Omit<Photo, "id">[]): void {
      const added = photos.map((photo) => ({ id: nextId(), ...photo }));
      albums = albums.map((album) =>
        album.id === albumId
          ? { ...album, photos: [...album.photos, ...added] }
          : album,
      );
    },

    addUser(input: Omit<User, "id">): User {
      const name = required("name", input.name, "Enter a name.");
      const email = required("email", input.email, "Enter an email address.");
      if (!emailPattern.test(email)) {
        throw new ValidationError(
          "email",
          "Enter a valid email address, such as name@example.com.",
        );
      }
      if (
        users.some((user) => user.email.toLowerCase() === email.toLowerCase())
      ) {
        throw new ValidationError(
          "email",
          "A user with this email address already exists.",
        );
      }
      const user: User = { id: nextId(), name, email, role: input.role };
      users = [...users, user];
      return user;
    },

    setRole(userId: string, role: Role): void {
      requireOtherUser(userId, "You cannot change your own role.");
      users = users.map((user) =>
        user.id === userId ? { ...user, role } : user,
      );
    },

    removeUser(userId: string): void {
      requireOtherUser(userId, "You cannot remove yourself.");
      users = users.filter((user) => user.id !== userId);
    },
  };
}
