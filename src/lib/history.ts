/** One undoable action: how to reverse it and how to apply it again. */
export interface HistoryEntry {
	undo: () => void;
	redo: () => void;
}

/** A bounded undo/redo stack. Recording a new action clears the redo stack. */
export class History {
	private undoStack: HistoryEntry[] = [];
	private redoStack: HistoryEntry[] = [];

	constructor(private readonly limit = 100) {}

	record(entry: HistoryEntry) {
		this.undoStack.push(entry);
		if (this.undoStack.length > this.limit) this.undoStack.shift();
		this.redoStack = [];
	}

	/** Returns false if there was nothing to undo. */
	undo(): boolean {
		const entry = this.undoStack.pop();
		if (!entry) return false;
		entry.undo();
		this.redoStack.push(entry);
		return true;
	}

	clear() {
		this.undoStack = [];
		this.redoStack = [];
	}

	/** Returns false if there was nothing to redo. */
	redo(): boolean {
		const entry = this.redoStack.pop();
		if (!entry) return false;
		entry.redo();
		this.undoStack.push(entry);
		return true;
	}
}
