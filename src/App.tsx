import { useEffect, useState } from 'react';
import { AppProvider, useApp } from './context/AppContext.tsx';
import { FirebaseErrorBoundary, FirebaseProvider } from './context/FirebaseContext.tsx';
import {
  CartDrawer,
  CompareModal,
  QuickViewModal,
  StoreFooter,
  StoreHeader,
} from './components/store/HeaderFooter.tsx';
import { HomePage } from './components/store/HomePage.tsx';
import { CatalogPage, CategoriesDirectoryPage } from './components/store/CatalogPage.tsx';
import { ProductDetailPage } from './components/store/ProductDetailPage.tsx';
import {
  CheckoutPage,
  OrderConfirmationPage,
  OrderTrackingPage,
  PayMongoSandboxPage,
} from './components/store/CheckoutFlow.tsx';
import {
  CustomerAccountPage,
  SupportAndAboutPage,
} from './components/store/AccountAndSupport.tsx';
import { AdminLoginPage } from './components/admin/AdminLoginPage.tsx';
import { AdminDashboard } from './components/admin/AdminDashboard.tsx';
import { StaffLoginPage } from './components/staff/StaffLoginPage.tsx';
import { StaffDashboard } from './components/staff/StaffDashboard.tsx';
import { OfflineIndicator } from './components/PWAControls.tsx';

function AppRouter() {
  const { route } = useApp();
  const rawPathname = route.split('?')[0];
  const pathname = rawPathname.length > 1 ? rawPathname.replace(/\/+$/, '') : rawPathname;

  // Separate Private Admin Interface
  if (pathname === '/admin/login') {
    return <AdminLoginPage />;
  }
  if (pathname === '/admin' || pathname.startsWith('/admin/')) {
    return <AdminDashboard />;
  }

  // Separate Staff Operations Portal
  if (pathname === '/staff/login') {
    return <StaffLoginPage />;
  }
  if (pathname === '/staff' || pathname.startsWith('/staff/')) {
    return <StaffDashboard />;
  }

  // Public Customer Storefront Interface
  let page = <HomePage />;
  if (pathname === '/shop') {
    page = <CatalogPage />;
  } else if (pathname === '/categories') {
    page = <CategoriesDirectoryPage />;
  } else if (pathname.startsWith('/product/')) {
    const slug = decodeURIComponent(pathname.replace('/product/', ''));
    page = <ProductDetailPage slug={slug} />;
  } else if (pathname === '/checkout') {
    page = <CheckoutPage />;
  } else if (pathname.startsWith('/paymongo-sandbox/')) {
    const sessionId = decodeURIComponent(pathname.replace('/paymongo-sandbox/', ''));
    page = <PayMongoSandboxPage sessionId={sessionId} />;
  } else if (pathname.startsWith('/order-confirmation/')) {
    const orderNumber = decodeURIComponent(pathname.replace('/order-confirmation/', ''));
    page = <OrderConfirmationPage orderNumber={orderNumber} />;
  } else if (pathname === '/track') {
    page = <OrderTrackingPage />;
  } else if (pathname.startsWith('/track/')) {
    const orderNumber = decodeURIComponent(pathname.replace('/track/', ''));
    page = <OrderTrackingPage initialOrderNumber={orderNumber} />;
  } else if (pathname === '/account') {
    page = <CustomerAccountPage />;
  } else if (pathname === '/support') {
    page = <SupportAndAboutPage mode="support" />;
  } else if (pathname === '/about') {
    page = <SupportAndAboutPage mode="about" />;
  }

  return (
    <div className="min-h-screen flex flex-col bg-[#090B0F] text-[#F4F6FA] overflow-x-clip">
      <StoreHeader />
      <main className="flex-1 min-w-0">{page}</main>
      <StoreFooter />
      <CartDrawer />
      <CompareModal />
      <QuickViewModal />
    </div>
  );
}

export default function App() {
  const [quotaExceeded, setQuotaExceeded] = useState(false);

  useEffect(() => {
    const onQuotaExceeded = () => setQuotaExceeded(true);
    window.addEventListener('gmp-quota-exceeded', onQuotaExceeded);
    return () => window.removeEventListener('gmp-quota-exceeded', onQuotaExceeded);
  }, []);

  return (
    <FirebaseErrorBoundary>
      <FirebaseProvider>
        <AppProvider>
          {quotaExceeded && (
            <div
              role="alert"
              className="sticky top-0 z-50 w-full bg-amber-950/95 border-b border-amber-500/50 text-amber-100 px-4 py-2.5 text-xs flex flex-wrap items-center justify-center gap-2 text-center"
            >
              <span>
                Google Maps daily quota limit reached for this demo key. Live map tiles or routes may be temporarily limited.
              </span>
              <a
                href="https://developers.google.com/maps/ai/ai-studio?utm_campaign=gmp_mcp_codeassist_v1_aistudio#quota_exceeded_errors"
                target="_blank"
                rel="noopener noreferrer"
                className="underline font-semibold text-amber-300 hover:text-white"
              >
                Quota limits details
              </a>
              <button
                type="button"
                onClick={() => setQuotaExceeded(false)}
                className="px-2 py-0.5 rounded border border-amber-400/40 text-[11px] hover:bg-amber-900/70"
              >
                Dismiss
              </button>
            </div>
          )}
          <AppRouter />
          <OfflineIndicator />
        </AppProvider>
      </FirebaseProvider>
    </FirebaseErrorBoundary>
  );
}
