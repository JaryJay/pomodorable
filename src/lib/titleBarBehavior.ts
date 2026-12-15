/**
 * Makes an element of our own title bar (TitleBar on Windows/Linux, the drag strip
 * on macOS) behave like a native one, which doesn't disturb the page when used:
 *
 * - An open dialog stays open when the bar is clicked or dragged. bits-ui closes
 *   dialogs on a pointerdown that bubbles up to the document from outside them.
 * - Focus stays where it was, e.g. in the task being edited.
 *
 * Use it as an attachment: `<header {@attach titleBar}>`.
 */
export function titleBar(node: HTMLElement) {
	const keepDialogsOpen = (event: PointerEvent) => event.stopPropagation();
	const keepFocus = (event: MouseEvent) => event.preventDefault();
	node.addEventListener("pointerdown", keepDialogsOpen);
	node.addEventListener("mousedown", keepFocus);
	return () => {
		node.removeEventListener("pointerdown", keepDialogsOpen);
		node.removeEventListener("mousedown", keepFocus);
	};
}
