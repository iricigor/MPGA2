// Stands in for src/main.ts in the load test: the gallery as after the sign-in, but with a made-up person instead of Clerk.
import { renderApiHealth, showApiHealth, waitForApi } from "../../src/api-health";
import { startGallery } from "../../src/gallery";
import { createApiStore } from "../../src/gallery-api";
import "../../src/api-health.css";

const { person, signIn } = window.loadTest;
const name = `${person[0].toUpperCase()}${person.slice(1)} Test`;
const email = `${person}@load-test.invalid`;

// Like Clerk's script: the page gets the token that it already has while more than 5 seconds of its 60 are left,
// and a new one is fetched 17 seconds before the end.
let current;
function renew() {
  const next = { token: fetch(`/load-test/token?person=${person}`).then((answer) => answer.text()), end: Infinity };
  void next.token.then((token) => {
    next.end = 1000 * JSON.parse(atob(token.split(".")[1].replaceAll("-", "+").replaceAll("_", "/"))).exp;
    current = next;
    setTimeout(() => { if (current === next) renew(); }, next.end - Date.now() - 17_000);
  });
  return next;
}
async function getToken() {
  if (!current || current.end - Date.now() <= 5_000) current = renew();
  return current.token;
}

const element = (selector) => document.querySelector(selector);
let isPolling = false;
let check;
showApiHealth(element("#api-health"), { shouldPoll: () => isPolling, onCheck: (running) => { check = running; } });
// Clerk needs this long to load, and then has the first token.
await Promise.all([getToken(), new Promise((resolve) => setTimeout(resolve, signIn - performance.now()))]);
const health = await waitForApi(new AbortController().signal, check);
renderApiHealth(element("#api-health"), health);
isPolling = true;
element("#welcome").hidden = true;
element("#gallery").hidden = false;
document.body.classList.add("gallery-open");
startGallery(element("#gallery"), { name, email, role: "Reader" }, () => {},
  createApiStore({ id: `user_${person}`, name, email, role: "Reader" }, getToken));
