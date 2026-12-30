const { createHash } = require("node:crypto");

/** The same in every album and safe to show to members, unlike the account ID or the email address. */
const uploaderId = (subject) => createHash("sha256").update(`uploader!${subject}`).digest("hex").slice(0, 32);

/** Accounts without a name use their email address as one, and that must not outlive the membership. */
const publicName = (name) => name && !name.includes("@") ? name : "";

/** What a new photo keeps about its uploader, so that the name survives the end of the membership. */
function uploaderFields(member, identity) {
  return { uploadedBy: identity.subject, uploaderName: publicName(member.name) || publicName(identity.name) };
}

/**
 * Returns a function that names the uploader of each given photo, or null when nobody is known.
 * The memberships and accounts are read once for all photos together.
 *
 * `uploadedBy` finds the account behind older photos, which do not carry it themselves.
 */
async function describeUploaders(photos, identity, { uploadedBy, listMembers, people }) {
  const uploaders = await Promise.all(photos.map((photo) => photo.uploadedBy || uploadedBy(photo)));
  const subjects = new Map(photos.map(({ id }, index) => [id, uploaders[index]]));
  const wanted = [...new Set(subjects.values())].filter(Boolean);
  if (!wanted.length) return () => null;
  const [members, accounts] = await Promise.all([
    listMembers(),
    // Names and pictures are extras: photos stay available when the account service does not answer.
    people(wanted).catch(() => new Map()),
  ]);
  const current = new Map(members.filter((member) => member.subject).map((member) => [member.subject, member]));
  return (photo) => {
    const subject = subjects.get(photo.id);
    if (!subject) return null;
    const member = current.get(subject);
    const account = accounts.get(subject);
    const name = member?.name || photo.uploaderName || publicName(account?.name) || member?.email;
    if (!name) return null;
    return {
      id: uploaderId(subject), name,
      // People who left keep only the name they are remembered by.
      imageUrl: (member && account?.imageUrl) || "",
      isSelf: subject === identity.subject,
    };
  };
}

const rememberMs = 5 * 60_000;

/** Looks up account names and pictures, briefly remembered because each page of photos names the same few people. */
function createPeople(clerk, now = Date.now) {
  const known = new Map();
  return async (subjects) => {
    if (known.size > 1000) known.clear();
    const missing = subjects.filter((subject) => !(known.get(subject)?.expires > now()));
    if (missing.length) {
      const data = [];
      // Clerk answers for at most 100 accounts at once, and a popular photo can have more reactions.
      for (let start = 0; start < missing.length; start += 100) {
        const userId = missing.slice(start, start + 100);
        data.push(...(await clerk.users.getUserList({ userId, limit: userId.length })).data);
      }
      const expires = now() + rememberMs;
      // A deleted account is remembered as well, without a name.
      for (const subject of missing) known.set(subject, { expires });
      for (const user of data) {
        known.set(user.id, {
          name: [user.firstName, user.lastName].filter(Boolean).join(" "),
          imageUrl: user.hasImage ? user.imageUrl : "", expires,
        });
      }
    }
    return new Map(subjects.map((subject) => [subject, known.get(subject)]));
  };
}

module.exports = { createPeople, describeUploaders, publicName, uploaderFields, uploaderId };
