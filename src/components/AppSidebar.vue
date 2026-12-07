<script setup>
import { useRoute } from 'vue-router'
import { Cpu, Files, Grid, Monitor } from '@element-plus/icons-vue'

const route = useRoute()

const items = [
  { name: 'projects', label: '项目集', icon: Grid, to: '/projects' },
  { name: 'servers', label: '服务器', icon: Monitor, to: '/servers' },
  { name: 'jdk', label: 'JDK', icon: Cpu, to: '/jdk' },
  { name: 'maven', label: 'Maven', icon: Files, to: '/maven' },
]
</script>

<template>
  <aside class="sidebar">
    <div class="sidebar__brand">
      <div class="brand">
        <span class="brand__mark">
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path d="M13.2 2 4.8 13.4h5.3L10 22l8.9-12h-5.6L13.2 2Z" fill="currentColor" />
          </svg>
        </span>
        <div>
          <div class="brand__name">FastBuild</div>
          <div class="brand__sub">快速部署控制台</div>
        </div>
      </div>
    </div>

    <nav class="nav-card">
      <div class="nav-label">控制面板</div>
      <router-link
        v-for="item in items"
        :key="item.name"
        :to="item.to"
        class="nav-item"
        :class="{ 'is-active': route.name === item.name }"
      >
        <el-icon class="nav-item__icon"><component :is="item.icon" /></el-icon>
        <span>{{ item.label }}</span>
      </router-link>
    </nav>

    <div class="sidebar__spacer" />

    <div class="sidebar__footer">
      <span class="version">v3.0.0</span>
      <span>本机运行</span>
    </div>
  </aside>
</template>
