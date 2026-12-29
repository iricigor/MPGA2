import type { ProfileInformation } from "./user-profile";

const morning = "Good morning";
const isMorning = (hour: number) => hour >= 5 && hour < 12;

/** Picks one greeting. "Good morning" takes part only during the morning. */
function pickGreeting(hour: number, random: () => number): string {
  const greetings = ["Hello", "Welcome back", ...(isMorning(hour) ? [morning] : [])];
  return greetings[Math.floor(random() * greetings.length)];
}

/** The name to greet a person by, or nothing. Never made from the email address. */
export function firstNameOf({ firstName, lastName }: Pick<ProfileInformation, "firstName" | "lastName">): string {
  const name = firstName?.trim() ?? "";
  if (name.includes("@")) return "";
  // Without a last name, the whole name may be in this field.
  return lastName?.trim() ? name : name.split(/\s+/)[0];
}

/** Keeps one greeting for the whole visit, unless the morning ends. */
export function createGreeting(name: string, random = Math.random) {
  let greeting = "";
  return (hour = new Date().getHours()): string => {
    if (!greeting || (greeting === morning && !isMorning(hour))) greeting = pickGreeting(hour, random);
    return `${greeting}${name && ` ${name}`}!`;
  };
}
