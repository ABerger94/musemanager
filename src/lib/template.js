// Same rules as electron/template.cjs, for previews in the broadcast box.
export function renderPrompt(text, slot, teamNames = []) {
  const vars = {
    name: slot?.name ?? '',
    login: slot?.login ?? '',
    notes: slot?.notes ?? '',
    role: slot?.role ?? '',
    team: teamNames[0] ?? '',
    teams: teamNames.join(', '),
  };
  return String(text).replace(/\{\{\s*(\w+)\s*\}\}/g, (m, key) => (key.toLowerCase() in vars ? vars[key.toLowerCase()] : m));
}
export const usesVariables = (text) => /\{\{\s*(name|login|notes|role|brief|memory|teams?)\s*\}\}/i.test(String(text));
