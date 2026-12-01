<script setup lang="ts">
import { useClientStatus, useMutation, useShape } from '@bolide/vue'
import { computed, ref, watch } from 'vue'
import { createList, joinList, myLists, myTodos } from '../shared/schema.ts'
import TodoList from './TodoList.vue'

const { rows: lists, status: listsStatus } = useShape(myLists)
const { rows: todos, status: todosStatus } = useShape(myTodos)
const sync = useClientStatus()
const { mutate: create } = useMutation(createList)
const { mutate: join, status: joinStatus, error: joinError } = useMutation(joinList)
const selected = ref<string>()
const newList = ref('')
const sorted = computed(() => [...lists.value].sort((a, b) => a.createdAt.localeCompare(b.createdAt)))
const current = computed(() => sorted.value.find((l) => l.id === selected.value) ?? sorted.value[0])

// A share link (?join=<list id>) adds this browser's user to the list; the list arrives once the server agrees.
const stop = watch(listsStatus, (status) => {
  if (status !== 'ready') return
  stop()
  const listId = new URLSearchParams(location.search).get('join')
  if (listId) {
    history.replaceState(null, '', location.pathname)
    join({ listId })
    selected.value = listId
  } else if (!lists.value.length) create({ id: crypto.randomUUID(), name: 'My todos' })
})

function addList() {
  const id = crypto.randomUUID()
  create({ id, name: newList.value })
  newList.value = ''
  selected.value = id
}
</script>

<template>
  <main>
    <h1>Todos</h1>
    <p v-if="listsStatus === 'loading'" class="muted">Loading…</p>
    <template v-else>
      <nav class="lists">
        <button v-for="l in sorted" :key="l.id" :class="{ current: l.id === current?.id }" @click="selected = l.id">{{ l.name }}</button>
        <form class="new-list" @submit.prevent="addList">
          <input v-model="newList" placeholder="New list" aria-label="New list" />
        </form>
      </nav>
      <p v-if="joinStatus === 'rejected'" class="error">Couldn't join: {{ joinError?.message }}</p>
      <TodoList v-if="current" :key="current.id" :list="current" :todos="todos.filter((t) => t.listId === current!.id)" />
    </template>
    <p v-if="listsStatus === 'error' || todosStatus === 'error'" class="error">Lost the connection; retrying…</p>
    <p v-if="!sync.online" class="muted">
      Offline<template v-if="sync.pending">: {{ sync.pending }} change{{ sync.pending > 1 ? 's' : '' }} will be sent when the server is back</template>.
    </p>
  </main>
</template>
