// 6° to the pin front end. Plain JavaScript modules, no build step.
// The server is the authority on game state; the screens in js/ render
// what it sends and forward the player's actions over a WebSocket.
import { screenTestScreen } from "./js/screentest.js";
import { loadMeta, modal, navigate, runHomeGuard, setRouter, settingsModal, store } from "./js/core.js";
import { enterRoom, leaveRoom } from "./js/conn.js";
import { initDropdowns } from "./js/dropdown.js";
import { loadShareToken, noteInvite } from "./js/share.js";
import {
  dailyScreen,
  duelSetupScreen,
  friendsSetupScreen,
  gamesScreen,
  golfSetupScreen,
  homeScreen,
  joinCodeScreen,
  joinRoomScreen,
  quickSetupScreen,
  statsScreen,
} from "./js/home.js";
import { builderScreen, coursePage, coursesScreen, exploreScreen, friendsScreen, myCoursesScreen } from "./js/courses.js";
import { onboardingScreen } from "./js/onboarding.js";
import { challengeScreen } from "./js/social.js";
import { authCallback, onAuthChange } from "./js/account.js";
import { clubhouseScreen, playerScreen } from "./js/clubhouse.js";
import { countReturn, leaderboardsScreen, officialScreen } from "./js/competition.js";
import { groupInviteScreen, groupScreen } from "./js/groups.js";
import { checkPolicies, legalScreen, updateFooter } from "./js/legal.js";
import "./js/room.js";
import { importMove, moveIfNeeded } from "./js/move.js";
import { tourData, tourScreen } from "./js/tour.js";
import { pointsScreen } from "./js/progress.js";

function route() {
  modal(null);
  noteInvite();
  // Supabase sends confirmation and password links to the Site URL when the
  // callback address isn't on its allow list: finish signing in wherever they land.
  if (/(^|[#&])(access_token|error_description)=/.test(location.hash)) return authCallback();
  const p = location.pathname;
  updateFooter(p);
  const roomMatch = p.match(/^\/room\/([A-Za-z0-9]{5})\/?$/);
  if (!roomMatch) leaveRoom();
  let m;
  if (p === "/" || p === "/index.html") {
    // New players see the tutorial first (once). They can skip it.
    if (!store.get("onboarded")) return onboardingScreen(true);
    return homeScreen();
  }
  if (p === "/how") return onboardingScreen(false);
  if (p === "/quick") return quickSetupScreen();
  if (p === "/golf" || p === "/play") return golfSetupScreen();
  if (p === "/create") return friendsSetupScreen();
  if (p === "/duel") return duelSetupScreen();
  if (p === "/friends") return friendsScreen();
  if (p === "/courses") return coursesScreen();
  if (p === "/courses/mine") return myCoursesScreen();
  if (p === "/courses/explore") return exploreScreen();
  if (p === "/courses/new") return navigate("/courses/build?new=1&auto=1", true);
  if (p === "/courses/build") return builderScreen();
  if ((m = p.match(/^\/c\/([A-Za-z0-9]{6})\/?$/))) return coursePage(m[1].toUpperCase());
  if (p === "/daily") return dailyScreen();
  if ((m = p.match(/^\/daily\/(\d{1,5})\/?$/))) return dailyScreen(Number(m[1]));
  if (p === "/q") return challengeScreen();
  if (p === "/auth/callback") return authCallback();
  if (p === "/clubhouse") return clubhouseScreen();
  if (p === "/official") return officialScreen();
  if (p === "/leaderboards") return leaderboardsScreen();
  if (p === "/tour" || p === "/tour/") return tourScreen();
  if (/^\/tour\/[a-z0-9-]+\/?$/.test(p)) return tourScreen(p.split("/")[2]);
  // Groups (formerly leagues): /l/CODE invitation links and /leagues/:id pages keep working.
  if ((m = p.match(/^\/[lg]\/([A-Za-z0-9]{6})\/?$/))) return groupInviteScreen(m[1].toUpperCase());
  if ((m = p.match(/^\/(?:groups|leagues)\/([0-9a-f-]{36})\/?$/))) return groupScreen(m[1]);
  if ((m = p.match(/^\/u\/([a-z0-9_]{3,20})\/?$/i))) return playerScreen(m[1].toLowerCase());
  if (p === "/stats" || p === "/profile") return statsScreen();
  if (p === "/points") return pointsScreen();
  if (p === "/daily/bonus" || p === "/screen-test") return screenTestScreen();
  if ((m = p.match(/^\/(about|support|privacy|terms|guidelines|credits)\/?$/))) return legalScreen(m[1]);
  if (p === "/games") return gamesScreen();
  if (p === "/join") return joinCodeScreen();
  if ((m = p.match(/^\/join\/([A-Za-z0-9]{5})\/?$/))) return joinRoomScreen(m[1].toUpperCase());
  if (roomMatch) return enterRoom(roomMatch[1].toUpperCase());
  navigate("/", true);
}
setRouter(route);
initDropdowns();
loadShareToken();
window.addEventListener("popstate", route);

document.addEventListener("click", (e) => {
  const a = e.target.closest("a[data-link]");
  if (a && !e.metaKey && !e.ctrlKey) {
    e.preventDefault();
    // Home from inside a game explains what happens while away first.
    if ((a.hasAttribute("data-home") || a.hasAttribute("data-guard")) && runHomeGuard(a.getAttribute("href"))) return;
    const href = a.getAttribute("href");
    // "Check again" re-runs the current screen.
    navigate(href, href === location.pathname + location.search);
    return;
  }
  if (e.target.closest("[data-ui=settings]")) settingsModal();
});

(async () => {
  // A new web address: take in progress carried from the old one, or send players on from an old one.
  if (await importMove()) return;
  await loadMeta();
  if (await moveIfNeeded()) return;
  route();
  countReturn();
  tourData().catch(() => {}); // championship names for notifications
  // Accounts that haven't accepted the current Terms and Privacy Policy are asked once (never mid-game).
  setTimeout(() => !location.pathname.startsWith("/room/") && checkPolicies(), 2500);
})();
// Signing in or out in another tab (or a session ending) redraws the current screen.
onAuthChange(() => !location.pathname.startsWith("/room/") && route());
