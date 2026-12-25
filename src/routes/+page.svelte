<script lang="ts">
  import { goto } from "$app/navigation";
  import { db } from "$lib/db.js";
  import { useLiveQuery } from "$lib/db.svelte.js";
  import { getAuth } from "$lib/auth.svelte.js";
  import {
    boardPath,
    buildBoardUri,
    generateTID,
    parseBoardUri,
    parsePrivateBoardUri,
    type BoardRef,
  } from "$lib/tid.js";
  import { createBoardSpace, describeSpaceError } from "$lib/space-api.js";
  import type { Board, Column } from "$lib/types.js";
  import { loadBoardFromConstellation } from "$lib/constellation.js";
  import { watchBoard } from "$lib/jetstream.js";
  import { grantTrust } from "$lib/trust.js";
  import { getDiscoveryState } from "$lib/discovery.svelte.js";
  import {
    archiveBoard,
    unarchiveBoard,
    leaveBoard,
  } from "$lib/board-actions.js";
  import BoardCard from "$lib/components/BoardCard.svelte";

  const auth = getAuth();
  const discovery = getDiscoveryState();

  // Show all boards — both owned and joined
  const allBoards = useLiveQuery<Board[]>(() => db.boards.toArray());

  const activeBoards = $derived(
    allBoards.current?.filter((b) => !b.archived) ?? [],
  );
  const archivedBoards = $derived(
    allBoards.current?.filter((b) => b.archived) ?? [],
  );

  let showArchived = $state(false);
  let newBoardName = $state("");
  let newBoardDescription = $state("");
  let newBoardPrivate = $state(false);
  let creating = $state(false);
  let createError = $state("");
  let joinUri = $state("");
  let joining = $state(false);
  let joinError = $state("");

  async function createBoard(e: Event) {
    e.preventDefault();
    const name = newBoardName.trim();
    if (!name || !auth.did) return;

    creating = true;
    createError = "";
    try {
      const rkey = generateTID();
      if (newBoardPrivate) {
        if (!auth.agent) return;
        try {
          await createBoardSpace(auth.agent, rkey);
        } catch (err) {
          console.error("Failed to create space:", err);
          createError = describeSpaceError(err);
          return;
        }
      }
      const now = new Date().toISOString();
      const defaultColumns: Column[] = [
        { id: generateTID(), name: "To Do", order: 0 },
        { id: generateTID(), name: "In Progress", order: 1 },
        { id: generateTID(), name: "Done", order: 2 },
      ];

      const description = newBoardDescription.trim() || undefined;

      await db.boards.add({
        rkey,
        did: auth.did,
        name,
        description,
        columns: defaultColumns,
        createdAt: now,
        ...(newBoardPrivate ? { private: true } : {}),
        syncStatus: "pending",
      });

      newBoardName = "";
      newBoardDescription = "";
      newBoardPrivate = false;
    } catch (err) {
      console.error("Failed to create board:", err);
    } finally {
      creating = false;
    }
  }

  function parseBoardInput(input: string): BoardRef | null {
    // Web URL: https://host/board/did/rkey, or /private/ for private boards
    const urlMatch = input.match(
      /\/(board|private)\/(did:[^/]+)\/([^/#?]+)\/?(?:[#?].*)?$/,
    );
    if (urlMatch) {
      const [, kind, ownerDid, rkey] = urlMatch;
      const uri = buildBoardUri(ownerDid, rkey, kind === "private");
      return { ownerDid, rkey, uri };
    }

    return parseBoardUri(input) ?? parsePrivateBoardUri(input);
  }

  async function joinBoard(e: Event) {
    e.preventDefault();
    const uri = joinUri.trim();
    if (!uri) return;

    joinError = "";
    joining = true;

    try {
      const parsed = parseBoardInput(uri);
      if (!parsed) {
        joinError = "Invalid format. Paste a board link or AT URI.";
        return;
      }

      const { ownerDid, rkey, uri: boardAtUri } = parsed;
      const isPrivate = parsePrivateBoardUri(boardAtUri) !== null;
      const path = boardPath({ did: ownerDid, rkey, private: isPrivate });

      // Check if we already have this board. The page of a private board does
      // the rest: it loads the board, and explains why if it can't.
      const existing = await db.boards
        .where("rkey")
        .equals(rkey)
        .filter((b) => b.did === ownerDid && !!b.private === isPrivate)
        .first();
      if (existing || isPrivate) {
        joinUri = "";
        goto(path);
        return;
      }

      // Fetch the board from Constellation + the participants' PDSes
      const release = watchBoard(boardAtUri);
      let ok: boolean;
      try {
        ok = await loadBoardFromConstellation(ownerDid, rkey, boardAtUri);
      } finally {
        release();
      }
      if (!ok) {
        joinError = "Could not fetch board. Check the URI and try again.";
        return;
      }

      // Auto-trust the board owner
      if (auth.did && ownerDid !== auth.did) {
        await grantTrust(auth.did, ownerDid, boardAtUri);
      }

      joinUri = "";
      goto(path);
    } catch (err) {
      console.error("Failed to join board:", err);
      joinError = "Failed to join board.";
    } finally {
      joining = false;
    }
  }

  async function handleArchive(board: Board) {
    await archiveBoard(board);
  }

  async function handleUnarchive(board: Board) {
    await unarchiveBoard(board);
  }

  async function handleLeave(board: Board) {
    if (!auth.did) return;
    await leaveBoard(board, auth.did);
  }
</script>

<div class="page">
  <div class="page-header">
    <h2>Your Boards</h2>
  </div>

  <form class="create-board-form" onsubmit={createBoard}>
    <div class="create-board-fields">
      <input
        type="text"
        bind:value={newBoardName}
        placeholder="New board name..."
        disabled={creating}
        required
      />
      <textarea
        bind:value={newBoardDescription}
        placeholder="Description (optional)"
        disabled={creating}
        rows="2"
      ></textarea>
      <label class="private-option">
        <input
          type="checkbox"
          bind:checked={newBoardPrivate}
          disabled={creating}
        />
        <span>
          Private
          <span class="private-hint"
            >Only people you add can see it. Not end-to-end encrypted.</span
          >
        </span>
      </label>
    </div>
    <button type="submit" disabled={creating || !newBoardName.trim()}>
      {creating ? "Creating..." : "Create Board"}
    </button>
  </form>

  {#if createError}
    <p class="join-error">{createError}</p>
  {/if}

  <form class="join-board-form" onsubmit={joinBoard}>
    <input
      type="text"
      bind:value={joinUri}
      placeholder="Paste a board link or AT URI to join..."
      disabled={joining}
    />
    <button type="submit" disabled={joining || !joinUri.trim()}>
      {joining ? "Joining..." : "Join Board"}
    </button>
  </form>
  {#if joinError}
    <p class="join-error">{joinError}</p>
  {/if}

  <div class="board-grid">
    {#if activeBoards.length > 0}
      {#each activeBoards as board (board.id)}
        <BoardCard
          {board}
          userDid={auth.did ?? undefined}
          onArchive={handleArchive}
          onLeave={handleLeave}
        />
      {/each}
    {:else if allBoards.current && discovery.isDiscovering}
      <p class="empty discovering">
        <span class="discover-spinner"></span>
        Discovering your boards...
      </p>
    {:else if allBoards.current}
      <p class="empty">
        No boards yet. Create one above or paste a board link to join.
      </p>
    {/if}
  </div>

  {#if archivedBoards.length > 0}
    <div class="archived-section">
      <button
        class="archived-toggle"
        onclick={() => (showArchived = !showArchived)}
      >
        {showArchived ? "Hide" : "Show"} Archived ({archivedBoards.length})
      </button>
      {#if showArchived}
        <div class="board-grid">
          {#each archivedBoards as board (board.id)}
            <BoardCard
              {board}
              userDid={auth.did ?? undefined}
              onUnarchive={handleUnarchive}
            />
          {/each}
        </div>
      {/if}
    </div>
  {/if}
</div>

<style>
  .page {
    max-width: 900px;
    margin: 0 auto;
    padding: 2rem 1.5rem;
  }

  .page-header {
    margin-bottom: 1.5rem;
  }

  .page-header h2 {
    margin: 0;
    font-size: 1.25rem;
    font-weight: 600;
  }

  .create-board-form,
  .join-board-form {
    display: flex;
    gap: 0.5rem;
    margin-bottom: 0.75rem;
  }

  .create-board-fields {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 0.375rem;
  }

  .create-board-form textarea {
    padding: 0.5rem 0.75rem;
    border: 1px solid var(--color-border);
    border-radius: var(--radius-md);
    font-size: 0.8125rem;
    background: var(--color-surface);
    color: var(--color-text);
    resize: vertical;
    font-family: inherit;
  }

  .create-board-form textarea:focus {
    outline: none;
    border-color: var(--color-primary);
    box-shadow: 0 0 0 2px var(--color-primary-alpha);
  }

  .join-board-form {
    margin-bottom: 1.5rem;
  }

  .create-board-form {
    align-items: flex-start;
  }

  .create-board-form input,
  .join-board-form input {
    flex: 1;
    padding: 0.625rem 0.75rem;
    border: 1px solid var(--color-border);
    border-radius: var(--radius-md);
    font-size: 0.875rem;
    background: var(--color-surface);
    color: var(--color-text);
  }

  .create-board-form .private-option {
    display: flex;
    align-items: baseline;
    gap: 0.5rem;
    font-size: 0.875rem;
    cursor: pointer;
  }

  .private-hint {
    margin-left: 0.25rem;
    font-size: 0.8125rem;
    color: var(--color-text-secondary);
  }

  .create-board-form input:focus,
  .join-board-form input:focus {
    outline: none;
    border-color: var(--color-primary);
    box-shadow: 0 0 0 2px var(--color-primary-alpha);
  }

  .create-board-form button,
  .join-board-form button {
    padding: 0.625rem 1.25rem;
    background: var(--color-primary);
    color: white;
    border: none;
    border-radius: var(--radius-md);
    font-size: 0.875rem;
    font-weight: 500;
    cursor: pointer;
    white-space: nowrap;
    transition: background 0.15s;
  }

  .create-board-form button:hover:not(:disabled),
  .join-board-form button:hover:not(:disabled) {
    background: var(--color-primary-hover);
  }

  .create-board-form button:disabled,
  .join-board-form button:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  .join-error {
    color: var(--color-error);
    font-size: 0.8125rem;
    margin: -0.5rem 0 1rem;
  }

  .board-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
    gap: 1rem;
  }

  .empty {
    grid-column: 1 / -1;
    text-align: center;
    color: var(--color-text-secondary);
    padding: 3rem 0;
  }

  .discovering {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 0.5rem;
  }

  .discover-spinner {
    width: 16px;
    height: 16px;
    border: 2px solid var(--color-border);
    border-top-color: var(--color-primary);
    border-radius: 50%;
    animation: spin 0.6s linear infinite;
  }

  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }

  .archived-section {
    margin-top: 2rem;
  }

  .archived-toggle {
    background: none;
    border: none;
    padding: 0.5rem 0;
    font-size: 0.8125rem;
    color: var(--color-text-secondary);
    cursor: pointer;
    margin-bottom: 0.75rem;
  }

  .archived-toggle:hover {
    color: var(--color-text);
  }
</style>
