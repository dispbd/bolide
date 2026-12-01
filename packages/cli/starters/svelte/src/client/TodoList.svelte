<script lang="ts">
  import type { ShapeRow } from '@bolide/data'
  import { addTodo, leaveList, type myLists, type myTodos } from '../shared/schema.ts'
  import { db } from './db.ts'
  import TodoItem from './TodoItem.svelte'

  let { list, todos }: { list: ShapeRow<typeof myLists>; todos: ShapeRow<typeof myTodos>[] } = $props()
  const add = db.mutation(addTodo)
  const leave = db.mutation(leaveList)
  let title = $state('')
  let copied = $state(false)
  const sorted = $derived([...todos].sort((a, b) => a.createdAt.localeCompare(b.createdAt)))
  const left = $derived(todos.filter((t) => !t.done).length)

  function submit(e: SubmitEvent) {
    e.preventDefault()
    // Shows in the list now; the input is cleared without waiting for the server.
    add.mutate({ id: crypto.randomUUID(), listId: list.id, title })
    title = ''
  }
  async function share() {
    await navigator.clipboard?.writeText(`${location.origin}/?join=${list.id}`)
    copied = true
  }
</script>

<section>
  <div class="row">
    <h2>{list.name}</h2>
    <span>
      <button onclick={share}>{copied ? 'Link copied' : 'Share'}</button>
      <button onclick={() => leave.mutate({ listId: list.id })}>Leave</button>
    </span>
  </div>
  <form onsubmit={submit}>
    <!-- svelte-ignore a11y_autofocus -->
    <input bind:value={title} placeholder="What needs doing?" aria-label="New todo" autofocus />
    <button disabled={!title.trim()}>Add</button>
  </form>
  {#if $add.status === 'rejected'}<p class="error">Not saved: {$add.error?.message}</p>{/if}
  <ul>
    {#each sorted as todo (todo.id)}
      <TodoItem {todo} />
    {/each}
  </ul>
  <p class="muted">{todos.length ? `${left} of ${todos.length} left` : 'Nothing to do. Share the list: whoever opens the link sees it and its changes live.'}</p>
</section>
