<script lang="ts">
  import { createList, joinList, myLists, myTodos } from '../shared/schema.ts'
  import { db } from './db.ts'
  import TodoList from './TodoList.svelte'

  const lists = db.shape(myLists)
  const todos = db.shape(myTodos)
  const sync = db.status
  const create = db.mutation(createList)
  const join = db.mutation(joinList)
  let selected = $state<string>()
  let newList = $state('')
  const sorted = $derived([...$lists.rows].sort((a, b) => a.createdAt.localeCompare(b.createdAt)))
  const current = $derived(sorted.find((l) => l.id === selected) ?? sorted[0])

  // A share link (?join=<list id>) adds this browser's user to the list; the list arrives once the server agrees.
  let started = false
  $effect(() => {
    if (started || $lists.status !== 'ready') return
    started = true
    const listId = new URLSearchParams(location.search).get('join')
    if (listId) {
      history.replaceState(null, '', location.pathname)
      join.mutate({ listId })
      selected = listId
    } else if (!$lists.rows.length) create.mutate({ id: crypto.randomUUID(), name: 'My todos' })
  })

  function addList(e: SubmitEvent) {
    e.preventDefault()
    const id = crypto.randomUUID()
    create.mutate({ id, name: newList })
    newList = ''
    selected = id
  }
</script>

<main>
  <h1>Todos</h1>
  {#if $lists.status === 'loading'}
    <p class="muted">Loading…</p>
  {:else}
    <nav class="lists">
      {#each sorted as l (l.id)}
        <button class={{ current: l.id === current?.id }} onclick={() => (selected = l.id)}>{l.name}</button>
      {/each}
      <form class="new-list" onsubmit={addList}>
        <input bind:value={newList} placeholder="New list" aria-label="New list" />
      </form>
    </nav>
    {#if $join.status === 'rejected'}<p class="error">Couldn't join: {$join.error?.message}</p>{/if}
    {#if current}
      {#key current.id}
        <TodoList list={current} todos={$todos.rows.filter((t) => t.listId === current.id)} />
      {/key}
    {/if}
  {/if}
  {#if $lists.status === 'error' || $todos.status === 'error'}<p class="error">Lost the connection; retrying…</p>{/if}
  {#if !$sync.online}
    <p class="muted">Offline{#if $sync.pending}: {$sync.pending} change{$sync.pending > 1 ? 's' : ''} will be sent when the server is back{/if}.</p>
  {/if}
</main>
