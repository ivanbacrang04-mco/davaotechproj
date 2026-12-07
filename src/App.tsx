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
    <div className="min-h-screen flex flex-col bg-[#090B0F] text-[#F4F6FA]">
      <StoreHeader />
      <main className="flex-1">{page}</main>
      <StoreFooter />
      <CartDrawer />
      <CompareModal />
      <QuickViewModal />
    </div>
  );
}

export default function App() {
  return (
    <FirebaseErrorBoundary>
      <FirebaseProvider>
        <AppProvider>
          <AppRouter />
          <OfflineIndicator />
        </AppProvider>
      </FirebaseProvider>
    </FirebaseErrorBoundary>
  );
}
