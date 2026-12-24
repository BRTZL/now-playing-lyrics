const el = (id: string) => document.getElementById(id)!;
const action = el("action") as HTMLAnchorElement;
const id = new URLSearchParams(location.search).get("c") ?? "";

function show(heading: string, text: string, check = "", label = ""): void {
  el("heading").textContent = heading;
  el("text").textContent = text;
  el("check").textContent = check;
  action.hidden = !label;
  action.textContent = label;
}

const expired = () => show("Code expired", "Tap Unlock controls on the other screen again and scan the new code.");
const offline = () => show("No connection", "Reload this page to try again.");

async function load(): Promise<void> {
  const res = await fetch(`/api/pair?c=${encodeURIComponent(id)}`);
  if (!res.ok) throw new Error(String(res.status));
  const { check, unlocked } = (await res.json()) as { check: string | null; unlocked: boolean };
  if (!check) return expired();
  if (!unlocked) {
    show("Is this you?", "Sign in with Spotify once so this phone can approve other screens.", "", "Continue with Spotify");
    action.href = `/login?pair=${encodeURIComponent(id)}`;
    return;
  }
  show("Unlock that screen?", "It will be able to control your music. Approve only if it shows this number:", check, "Approve");
  action.onclick = (e) => {
    e.preventDefault();
    action.hidden = true;
    approve().catch(offline);
  };
}

async function approve(): Promise<void> {
  const res = await fetch(`/api/pair/approve?c=${encodeURIComponent(id)}`, { method: "POST" });
  if (!res.ok) throw new Error(String(res.status));
  const { result } = (await res.json()) as { result: string };
  if (result === "ok") show("Unlocked", "The controls appear on the other screen in a moment. You can close this page.");
  else expired();
}

load().catch(offline);
