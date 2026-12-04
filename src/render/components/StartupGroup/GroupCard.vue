<template>
  <section
    class="min-w-0 rounded-md border border-[var(--el-border-color-light)] bg-[var(--el-bg-color)]"
  >
    <div class="flex min-h-[52px] items-center gap-2 px-3 py-1.5">
      <yb-icon
        v-if="reorderEnabled"
        class="startup-group-card-drag-handle h-5 w-5 flex-shrink-0 cursor-grab text-zinc-400 active:cursor-grabbing"
        :svg="import('@/svg/handle.svg?raw')"
      />
      <button
        type="button"
        class="flex min-w-0 flex-1 items-center gap-2 rounded text-left hover:text-[var(--el-color-primary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--el-color-primary)]"
        :aria-expanded="expanded"
        :aria-controls="detailsId"
        @click="expanded = !expanded"
      >
        <el-icon class="shrink-0 text-zinc-500">
          <ArrowDown v-if="expanded" />
          <ArrowRight v-else />
        </el-icon>
        <span
          class="h-2.5 w-2.5 shrink-0 rounded-full"
          :style="{ backgroundColor: group.color || '#409eff' }"
          aria-hidden="true"
        ></span>
        <strong class="max-w-[65%] shrink-0 truncate text-sm" :title="group.name">
          {{ group.name }}
        </strong>
        <span class="min-w-0 truncate text-xs text-zinc-500" :title="memberSummary">
          {{ memberSummary }}
        </span>
      </button>
      <el-tooltip
        v-if="isDefault"
        :content="I18nT('common.startupGroup.defaultTooltip')"
        placement="top"
        :show-after="600"
      >
        <el-tag class="shrink-0" size="small" effect="plain">
          {{ I18nT('common.startupGroup.default') }}
        </el-tag>
      </el-tooltip>
      <el-switch
        class="shrink-0"
        :aria-label="group.name"
        :model-value="groupRunning"
        :disabled="groupDisabled"
        :before-change="groupBeforeChange"
      />
      <el-dropdown class="shrink-0" trigger="click" @command="handleCommand">
        <el-button
          :icon="MoreFilled"
          :aria-label="I18nT('common.startupGroup.actions', { name: group.name })"
          size="small"
          text
        />
        <template #dropdown>
          <el-dropdown-menu>
            <el-dropdown-item command="edit" :icon="Edit">
              {{ I18nT('common.action.edit') }}
            </el-dropdown-item>
            <el-dropdown-item command="default" :disabled="defaultDisabled">
              {{
                I18nT(
                  isDefault ? 'common.startupGroup.clearDefault' : 'common.startupGroup.setDefault'
                )
              }}
            </el-dropdown-item>
            <el-dropdown-item command="delete" :icon="Delete" divided>
              {{ I18nT('common.action.delete') }}
            </el-dropdown-item>
          </el-dropdown-menu>
        </template>
      </el-dropdown>
    </div>

    <div :id="detailsId" v-show="expanded" class="border-t border-[var(--el-border-color-light)]">
      <template v-if="expanded">
        <p
          v-if="group.description"
          class="whitespace-pre-wrap break-words px-4 py-2 text-xs text-zinc-500"
        >
          {{ group.description }}
        </p>
        <ul v-if="group.items.length" class="divide-y divide-[var(--el-border-color-lighter)]">
          <li
            v-for="item in group.items"
            :key="item.id"
            class="flex min-h-10 items-center justify-between gap-3 py-1 pl-9 pr-12"
          >
            <span class="min-w-0 truncate text-sm" :title="memberPath(item)">
              {{ memberDisplayTitle(item) }}
            </span>
            <el-switch
              class="shrink-0"
              :aria-label="memberDisplayTitle(item)"
              :model-value="memberRunning(item)"
              :disabled="StartupGroupManager.isMemberDisabled(item)"
              :before-change="() => memberBeforeChange(item)"
            />
          </li>
        </ul>
        <p v-else class="px-4 py-2 text-sm text-zinc-500">
          {{ I18nT('common.startupGroup.emptyMembers') }}
        </p>
      </template>
    </div>
  </section>
</template>

<script lang="ts" setup>
  import { ArrowDown, ArrowRight, Delete, Edit, MoreFilled } from '@element-plus/icons-vue'
  import { computed, ref, useId } from 'vue'

  import { I18nT } from '@lang/index'
  import { StartupGroup } from './class/StartupGroup'
  import { StartupGroupManager } from './class/StartupGroupManager'
  import type { StartupGroupItem } from './type'

  const props = defineProps<{
    group: StartupGroup
    isDefault: boolean
    reorderEnabled?: boolean
  }>()

  const emit = defineEmits<{
    'group-change': [group: StartupGroup, enabled: boolean]
    'member-change': [group: StartupGroup, item: StartupGroupItem, enabled: boolean]
    edit: [group: StartupGroup]
    delete: [group: StartupGroup]
    'default-change': [group: StartupGroup, enabled: boolean]
  }>()

  const expanded = ref(false)
  const detailsId = useId()
  const groupRunning = computed(() => StartupGroupManager.isGroupRunning(props.group))
  const groupDisabled = computed(
    () =>
      StartupGroupManager.busy ||
      StartupGroupManager.isGroupExecuting(props.group) ||
      props.group.items.length === 0
  )
  const defaultDisabled = computed(() => StartupGroupManager.busy || props.group.items.length === 0)

  const memberPath = (item: StartupGroupItem) => StartupGroupManager.getMemberPath(item)
  const memberDisplayTitle = (item: StartupGroupItem) =>
    StartupGroupManager.getMemberDisplayTitle(item, I18nT('common.startupGroup.noRemark'))
  const memberSummary = computed(
    () =>
      props.group.items.map(memberDisplayTitle).join(' / ') ||
      I18nT('common.startupGroup.emptyMembers')
  )
  const memberRunning = (item: StartupGroupItem) => StartupGroupManager.isMemberRunning(item)

  const groupBeforeChange = () => {
    emit('group-change', props.group, !groupRunning.value)
    return false
  }
  const memberBeforeChange = (item: StartupGroupItem) => {
    emit('member-change', props.group, item, !memberRunning(item))
    return false
  }

  const handleCommand = (command: 'edit' | 'default' | 'delete') => {
    switch (command) {
      case 'edit':
        emit('edit', props.group)
        break
      case 'default':
        emit('default-change', props.group, !props.isDefault)
        break
      case 'delete':
        emit('delete', props.group)
        break
    }
  }
</script>
