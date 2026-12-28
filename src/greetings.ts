import { preference } from "./preferences.ts";

export const greetingChoice = preference("greeting", ["varied", "hello", "welcome-back", "off"], "varied");

const morning = "Good morning";
const isMorning = (hour: number) => hour >= 5 && hour < 12;

/** Picks one greeting. "Good morning" takes part only during the morning. */
export function pickGreeting(choice: typeof greetingChoice.value, hour: number, random = Math.random): string {
  if (choice === "off") return "";
  if (choice === "hello") return "Hello";
  if (choice === "welcome-back") return "Welcome back";
  const greetings = ["Hello", "Welcome back", ...(isMorning(hour) ? [morning] : [])];
  return greetings[Math.floor(random() * greetings.length)];
}

/** Keeps one greeting for the whole visit, unless the choice changes or the morning ends. */
export function createGreeting(random = Math.random) {
  let choice: typeof greetingChoice.value | undefined;
  let text = "";
  return (hour = new Date().getHours()): string => {
    if (choice !== greetingChoice.value || (text === morning && !isMorning(hour))) {
      choice = greetingChoice.value;
      text = pickGreeting(choice, hour, random);
    }
    return text;
  };
}