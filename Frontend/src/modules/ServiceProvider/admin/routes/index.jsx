import React, { lazy, Suspense } from 'react';
import { Routes, Route, Navigate } from 'react-router-dom';
import HomeServicesLayout from '../home/HomeServicesLayout';

// Home services admin (workers only, no vendors). Mounted at /admin/sp/* by master's AdminRouter, behind its
// ProtectedRoute; /admin/login is the single door. Plan: Backend-v2/docs/services-vertical-plan.md.
//
// The older vendor-based pages in ../pages (Vendors, Plans, Scrap, ...) are deliberately NOT routed any more: they
// talk to the old service-provider backend, which this platform does not have. They can be deleted once nobody needs them.

const Dashboard = lazy(() => import('../home/Dashboard'));
const Categories = lazy(() => import('../home/Categories'));
const Services = lazy(() => import('../home/Services'));
const Zones = lazy(() => import('../home/Zones'));
const Workers = lazy(() => import('../home/Workers'));
const Bookings = lazy(() => import('../home/Bookings'));
const Money = lazy(() => import('../home/Money'));
const Finance = lazy(() => import('../home/Finance'));
const Reviews = lazy(() => import('../home/Reviews'));
const SettingsPage = lazy(() => import('../home/SettingsPage'));
const Customers = lazy(() => import('../home/Customers'));
const Reports = lazy(() => import('../home/Reports'));
const Support = lazy(() => import('../home/Support'));
const NotBuilt = lazy(() => import('../home/NotBuilt'));

const Fallback = () => <div className="p-10 text-center text-sm text-slate-500">Loading…</div>;

const ServiceProviderAdminRoutes = () => (
  <Suspense fallback={<Fallback />}>
    <Routes>
      <Route path="/" element={<HomeServicesLayout />}>
        <Route index element={<Navigate to="dashboard" replace />} />
        <Route path="dashboard" element={<Dashboard />} />
        <Route path="bookings" element={<Bookings />} />
        <Route path="bookings/:status" element={<Bookings />} />
        <Route path="categories" element={<Categories />} />
        <Route path="services" element={<Services />} />
        <Route path="workers" element={<Workers />} />
        <Route path="workers/:status" element={<Workers />} />
        <Route path="money" element={<Money />} />
        <Route path="money/:status" element={<Money />} />
        <Route path="finance" element={<Finance />} />
        <Route path="reviews" element={<Reviews />} />
        <Route path="zones" element={<Zones />} />
        <Route path="settings" element={<SettingsPage />} />
        <Route path="customers" element={<Navigate to="all" replace />} />
        <Route path="customers/:tab" element={<Customers />} />
        <Route path="reports" element={<Navigate to="bookings" replace />} />
        <Route path="reports/:kind" element={<Reports />} />
        <Route path="support" element={<Navigate to="open" replace />} />
        <Route path="support/:tab" element={<Support />} />
        {/* in the menu, but the services backend has no API for this yet */}
        <Route path="notifications" element={<NotBuilt kind="notifications" />} />
      </Route>
      <Route path="*" element={<Navigate to="/admin/sp/dashboard" replace />} />
    </Routes>
  </Suspense>
);

export default ServiceProviderAdminRoutes;
