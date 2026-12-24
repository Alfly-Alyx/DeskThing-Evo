import { useAppStore, useSettingsStore } from '@src/stores'
import AppPage from '../../pages/app'
import LandingPage from '../../pages/landing'
import React, { useEffect } from 'react'
import { Route, Routes, useNavigate } from 'react-router-dom'
import NowPlaying from '@src/pages/nowplaying'
import UtilityPage from '@src/pages/settings'
import DashboardPage from '@src/pages/dashboard'
import ClockPage from '@src/pages/clock'
import Logger from '@src/utils/Logger'
import { getUnavailableAppFallback, SystemApps } from '@src/utils/appNavigation'

/**
 * The main navigation router component for the application. This component sets up the routing
 * structure and maps routes to the appropriate page components.
 * 
 * The router handles the following functionality:
 * - Redirects the user to the appropriate page based on their preferences and onboarding status
 * - Defines the routes for the core system applications (e.g. "nowplaying", "dashboard", "settings")
 * - Handles routing to user-specific application pages (e.g. "/app/:app")
 * - Provides a fallback route to the landing page for any unmatched routes
 */
const NavRouter: React.FC = () => {
  const navigate = useNavigate()
  const preferences = useSettingsStore((store) => store.preferences)
  const updateCurrentView = useSettingsStore((store) => store.updateCurrentView)
  const apps = useAppStore((store) => store.apps)
  const appsLoaded = useAppStore((store) => store.appsLoaded)

  useEffect(() => {
    if (!preferences.onboarding) return
    const fallback = getUnavailableAppFallback(preferences.currentView?.name, apps, appsLoaded)
    if (fallback) updateCurrentView(fallback)
  }, [apps, appsLoaded, preferences.currentView?.name, preferences.onboarding, updateCurrentView])

  useEffect(() => {
    const currentView = preferences.currentView?.name || 'dashboard'
    if (preferences.onboarding) {
      if (SystemApps.includes(currentView)) {
        navigate('/' + currentView)
      } else {
        navigate('/app/' + currentView)
      }
    } else {
      Logger.info('User onboarding incomplete, navigating to landing page')
      navigate('/')
    }
  }, [navigate, preferences])

  return (
    <>
      <Routes>
        <Route path={'/'} element={<LandingPage />} />
        <Route path={'/preferences'} element={<LandingPage />} />
        <Route path={'/developer'} element={<LandingPage />} />
        <Route path={'/nowplaying'} element={<NowPlaying />} />
        <Route path={'/dashboard'} element={<DashboardPage />} />
        <Route path={'/clock'} element={<ClockPage />} />
        <Route path={'/settings'} element={<UtilityPage />} />
        <Route path={'/utility'} element={<UtilityPage />} />
        <Route path={'/utility/:app'} element={<UtilityPage />} />
        <Route path={'/app/:app'} element={<AppPage />} />
        <Route path={'/app'} element={<AppPage />} />
        <Route path={'*'} element={<DashboardPage />} />
      </Routes>
    </>
  )
}

export default NavRouter
