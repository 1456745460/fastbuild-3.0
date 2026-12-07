import { createRouter, createWebHashHistory } from 'vue-router'

const routes = [
  { path: '/', redirect: '/projects' },
  { path: '/projects', name: 'projects', component: () => import('../views/ProjectsView.vue') },
  { path: '/servers', name: 'servers', component: () => import('../views/ServersView.vue') },
  { path: '/jdk', name: 'jdk', component: () => import('../views/JdkView.vue') },
  { path: '/maven', name: 'maven', component: () => import('../views/MavenView.vue') },
  { path: '/deploy/:id', name: 'deploy', component: () => import('../views/DeployView.vue') },
  { path: '/:pathMatch(.*)*', redirect: '/projects' },
]

export default createRouter({
  history: createWebHashHistory(),
  routes,
})
