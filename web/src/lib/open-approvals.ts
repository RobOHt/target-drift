/**
 * Open the Approvals drawer from inside a view (What if, Ask). The drawer belongs to the shell; its top bar
 * button (data-testid="open-approvals") stays in the DOM at every width (hidden under 640 px, where the menu
 * has a copy), so clicking it programmatically opens the drawer, and focus returns to the caller on close.
 */
export function openApprovals(): boolean {
  const button = document.querySelector<HTMLButtonElement>('[data-testid="open-approvals"]');
  if (!button) return false;
  button.click();
  return true;
}
