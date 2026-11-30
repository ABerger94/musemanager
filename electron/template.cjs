// Prompt templates: {{name}}, {{login}}, {{notes}}, {{team}} / {{teams}} are filled in per account,
// so one broadcast can give each agent its own version. Unknown {{words}} are left as typed.
function renderPrompt(text, slot, teamNames = []) {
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

const usesVariables = (text) => /\{\{\s*(name|login|notes|role|brief|memory|teams?)\s*\}\}/i.test(String(text));

module.exports = { renderPrompt, usesVariables };
