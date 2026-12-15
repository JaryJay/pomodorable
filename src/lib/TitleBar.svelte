<script lang="ts">
    import { onMount } from "svelte";
    import { getCurrentWindow } from "@tauri-apps/api/window";
    import MaterialSymbolsRemove from "~icons/material-symbols/remove";
    import MaterialSymbolsCropSquareOutline from "~icons/material-symbols/crop-square-outline";
    import MaterialSymbolsFilterNoneOutline from "~icons/material-symbols/filter-none-outline";
    import MaterialSymbolsClose from "~icons/material-symbols/close";
    import { titleBar } from "./titleBarBehavior";

    /**
     * Our own title bar for Windows and Linux, where the window has no native one.
     * The bar drags the window and double-clicking it maximizes. On Windows 11 the
     * maximize button is covered by an invisible native window (the snap-layout
     * plugin, registered in main.rs and looking for #titlebar-maximize) so hovering
     * it shows Snap Layouts; that window also does the maximizing on click.
     */

    const appWindow = getCurrentWindow();

    let maximized = $state(false);
    /** The window title, which the Rust side keeps up to date with the time left and task. */
    let title = $state("Pomodorable");

    onMount(() => {
        let unlisten: (() => void) | undefined;
        let destroyed = false;
        const refreshMaximized = async () => (maximized = await appWindow.isMaximized());
        (async () => {
            const stop = await appWindow.onResized(() => refreshMaximized().catch(console.error));
            if (destroyed) return stop();
            unlisten = stop;
            await refreshMaximized();
        })().catch(console.error);

        // There's no event for title changes, so ask a couple of times a second.
        const refreshTitle = () => {
            if (document.visibilityState === "hidden") return;
            appWindow.title().then((t) => (title = t), console.error);
        };
        refreshTitle();
        const poll = setInterval(refreshTitle, 500);

        return () => {
            destroyed = true;
            unlisten?.();
            clearInterval(poll);
        };
    });

    const buttonClass =
        "flex h-8 w-[46px] items-center justify-center text-white/80 transition-colors duration-100 hover:text-white";
</script>

<!-- "deep": the whole bar drags, except its buttons. Like a native title bar, it
     works while a dialog is open (see titleBarBehavior.ts). -->
<header
    data-tauri-drag-region="deep"
    {@attach titleBar}
    class="pointer-events-auto fixed inset-x-0 top-0 z-[60] flex h-8 select-none items-center border-b border-indigo-100/10 bg-indigo-950/30 backdrop-blur-md"
>
    <span class="min-w-0 flex-1 truncate pl-3 text-left text-xs text-white/70 tabular-nums">{title}</span>
    <button
        type="button"
        class="{buttonClass} hover:bg-white/10 active:bg-white/5"
        title="Minimize"
        aria-label="Minimize"
        onclick={() => appWindow.minimize().catch(console.error)}
    >
        <MaterialSymbolsRemove class="text-base" />
    </button>
    <!-- On Windows 11 the snap-layout plugin's native overlay takes the hover, so it
         adds .is-hovered instead of the webview seeing :hover. -->
    <button
        id="titlebar-maximize"
        type="button"
        class="{buttonClass} hover:bg-white/10 active:bg-white/5 [&.is-hovered]:bg-white/10 [&.is-hovered]:text-white"
        title={maximized ? "Restore" : "Maximize"}
        aria-label={maximized ? "Restore" : "Maximize"}
        onclick={() => appWindow.toggleMaximize().catch(console.error)}
    >
        {#if maximized}
            <MaterialSymbolsFilterNoneOutline class="text-sm" />
        {:else}
            <MaterialSymbolsCropSquareOutline class="text-sm" />
        {/if}
    </button>
    <!-- Closing hides the window to the tray (see on_window_event in main.rs). -->
    <button
        type="button"
        class="{buttonClass} hover:bg-[#c42b1c] active:bg-[#c42b1c]/80"
        title="Close"
        aria-label="Close"
        onclick={() => appWindow.close().catch(console.error)}
    >
        <MaterialSymbolsClose class="text-base" />
    </button>
</header>
