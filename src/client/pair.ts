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

const expired = () => show("Code expired", "Start again on the other screen and scan the new code.");
const offline = () => show("No connection", "Reload this page to try again.");

async function load(): Promise<void> {
  const res = await fetch(`/api/pair?c=${encodeURIComponent(id)}`);
  if (!res.ok) throw new Error(String(res.status));
  const { check, signedIn } = (await res.json()) as { check: string | null; signedIn: boolean };
  if (!check) return expired();
  if (!signedIn) {
    show("Sign in first", "Then you can approve the other screen from this phone.", "", "Continue with Spotify");
    action.href = `/login?pair=${encodeURIComponent(id)}`;
    return;
  }
  show("Sign in that screen?", "It will show what you play and can control your music. Approve only if a screen in front of you shows this number:", check, "Approve");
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
  if (result === "ok") show("Signed in", "Your music appears on the other screen in a moment. You can close this page.");
  else expired();
}

load().catch(offline);
