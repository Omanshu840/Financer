// Tracks unsaved forms so a service-worker update never reloads over them.
const owners = new Set<string>();
export function setDirty(owner: string, dirty: boolean) {
  if (dirty) owners.add(owner);
  else owners.delete(owner);
}
export const hasUnsavedChanges = () => owners.size > 0;
