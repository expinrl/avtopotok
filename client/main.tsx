import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import './index.css';
import { Layout } from './components/Layout';
import { Home } from './pages/Home';
import { Feed } from './pages/Feed';
import { ListingPage } from './pages/ListingPage';
import { Market } from './pages/Market';
import { Favorites } from './pages/Favorites';
import { Valuation } from './pages/Valuation';
import { Check } from './pages/Check';
import { Sources } from './pages/Sources';
import { Import } from './pages/Import';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      refetchOnWindowFocus: false,
      staleTime: 20_000,
    },
  },
});

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <Routes>
          <Route element={<Layout />}>
            <Route path="/" element={<Home />} />
            <Route path="/feed" element={<Feed />} />
            <Route path="/listing/:id" element={<ListingPage />} />
            <Route path="/market" element={<Market />} />
            <Route path="/favorites" element={<Favorites />} />
            <Route path="/valuation" element={<Valuation />} />
            <Route path="/check" element={<Check />} />
            <Route path="/sources" element={<Sources />} />
            <Route path="/import" element={<Import />} />
            <Route path="*" element={<Navigate to="/feed" replace />} />
          </Route>
        </Routes>
      </BrowserRouter>
    </QueryClientProvider>
  </React.StrictMode>,
);
