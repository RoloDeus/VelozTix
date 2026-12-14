import { useCallback, useEffect, useState } from 'react';
import {
  AppRole,
  BcvExchangeRateInfo,
  BuyerCheckoutForm,
  BuyerStep,
  CreateNewEventInput,
  EventItem,
  OrderListFilter,
  TicketOrder,
} from './types/veloztix';
import {
  createEmptyCheckoutFormState,
  enforceZeroPersistentPiiStorage,
} from './utils/security';
import {
  cancelOrReverseTicketOrder,
  confirmTicketOrderPayment,
  createOrganizerEvent,
  createTicketReservation,
  expireTicketOrderKeepHold,
  fetchLiveAudienceAnalytics,
  fetchLiveBcvRate,
  fetchLiveEvents,
  fetchLiveOrganizerOrders,
  fetchLiveReconciliationPage,
  fetchLiveTelemetryAnalytics,
  getAllOrders,
  getAudienceAnalytics,
  getCurrentBcvRate,
  getEventById,
  getEventsCatalog,
  getReconciliationSummary,
  incrementEventViewCount,
  PaginationMeta,
  restockEventToOriginal,
  runCommercialReconciliation,
  simulateEventSoldOut,
} from './services/apiClient';
import { useBehavioralTelemetry } from './hooks/useBehavioralTelemetry';
import { Navbar } from './components/Navbar';
import { CatalogView } from './views/CatalogView';
import { BuyerCheckoutView } from './views/BuyerCheckoutView';
import { PaymentQRView } from './views/PaymentQRView';
import { TicketSuccessView } from './views/TicketSuccessView';
import { OrganizerPortalView } from './views/OrganizerPortalView';

export function App() {
  const [activeRole, setActiveRole] = useState<AppRole>('buyer');
  const [buyerStep, setBuyerStep] = useState<BuyerStep>('catalog');

  const [events, setEvents] = useState<EventItem[]>(() => getEventsCatalog());
  const [orders, setOrders] = useState<TicketOrder[]>(() => getAllOrders().slice(0, 10));
  const [ordersFilter, setOrdersFilter] = useState<OrderListFilter>('all');
  const [ordersPage, setOrdersPage] = useState<number>(1);
  const [ordersPagination, setOrdersPagination] = useState<PaginationMeta>(() => ({
    page: 1,
    page_size: 10,
    total_items: getAllOrders().length,
    total_pages: 1,
    has_next: false,
    has_prev: false,
  }));
  const [ordersTotalCount, setOrdersTotalCount] = useState<number>(
    () => getAllOrders().length
  );
  const [reconciliationPage, setReconciliationPage] = useState<number>(1);
  const [reconciliation, setReconciliation] = useState(() =>
    getReconciliationSummary()
  );
  const [analytics, setAnalytics] = useState(() => getAudienceAnalytics());
  const [bcvRate, setBcvRate] = useState<BcvExchangeRateInfo>(() =>
    getCurrentBcvRate()
  );

  const [selectedEventId, setSelectedEventId] = useState<string | null>(null);
  const [ticketQty, setTicketQty] = useState<number>(1);

  const [checkoutForm, setCheckoutForm] = useState<BuyerCheckoutForm>(() =>
    createEmptyCheckoutFormState()
  );

  const refreshAnalyticsLive = useCallback(async () => {
    const latest = await fetchLiveAudienceAnalytics();
    setAnalytics(latest);
  }, []);

  const loadOrdersPage = useCallback(
    async (page: number, status: OrderListFilter) => {
      const res = await fetchLiveOrganizerOrders({
        page,
        pageSize: 10,
        status,
        sort: 'recent',
      });
      setOrders(res.items);
      setOrdersPagination(res.pagination);
      setOrdersPage(res.pagination.page);
      setOrdersTotalCount(res.summary?.total_orders ?? res.pagination.total_items);
    },
    []
  );

  const loadReconciliationPage = useCallback(async (page: number) => {
    const nextRec = await fetchLiveReconciliationPage(page, 10);
    setReconciliation(nextRec);
    setReconciliationPage(nextRec.pagination?.page ?? page);
  }, []);

  const refreshStoreViews = useCallback(() => {
    setEvents(getEventsCatalog());
    setAnalytics(getAudienceAnalytics());
    void refreshAnalyticsLive();
  }, [refreshAnalyticsLive]);

  useEffect(() => {
    enforceZeroPersistentPiiStorage();
    fetchLiveBcvRate().then((rate) => {
      setBcvRate(rate);
      refreshStoreViews();
    });
    fetchLiveEvents().then(() => refreshStoreViews());
    void loadOrdersPage(1, 'all');
    void loadReconciliationPage(1);
    void refreshAnalyticsLive();
  }, [loadOrdersPage, loadReconciliationPage, refreshStoreViews, refreshAnalyticsLive]);

  const [activeOrder, setActiveOrder] = useState<TicketOrder | null>(null);
  const [isProcessing, setIsProcessing] = useState<boolean>(false);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  const [catalogNotice, setCatalogNotice] = useState<string | null>(null);

  // Telemetría ejecutándose silenciosamente en código (sin UI técnica)
  const {
    recordFieldFocus,
    recordFieldKeyDown,
    recordFieldPaste,
    recordFieldChange,
    recordFieldBlur,
    suspiciousFields,
    captureSnapshot,
    resetSessionTelemetry,
  } = useBehavioralTelemetry();

  const selectedEvent = selectedEventId
    ? events.find((e) => e.id === selectedEventId) ||
      getEventById(selectedEventId) ||
      null
    : null;

  const handleGoHome = () => {
    setActiveRole('buyer');
    setBuyerStep('catalog');
    setSelectedEventId(null);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleSelectEvent = (event: EventItem) => {
    incrementEventViewCount(event.id);
    setCatalogNotice(null);
    setSelectedEventId(event.id);
    setTicketQty(1);
    setBuyerStep('event_detail');
    refreshStoreViews();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleStartCheckout = () => {
    setCheckoutError(null);
    setBuyerStep('checkout');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  // Secuencia 1: Autorización / Reserva y Generación de QR Dinámico
  const handleGeneratePaymentOrder = async () => {
    if (!selectedEvent) return;
    setIsProcessing(true);
    setCheckoutError(null);

    try {
      const telemetrySnapshot = captureSnapshot();
      const reservedOrder = await createTicketReservation(
        selectedEvent.id,
        ticketQty,
        checkoutForm,
        telemetrySnapshot
      );

      // Limpieza inmediata de PII en memoria volátil tras seudonimizar y crear la reserva
      setCheckoutForm(createEmptyCheckoutFormState());
      setActiveOrder(reservedOrder);
      refreshStoreViews();
      void loadOrdersPage(1, ordersFilter);
      void loadReconciliationPage(1);
      fetchLiveTelemetryAnalytics().then(setAnalytics);
      setBuyerStep('payment_qr');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err) {
      fetchLiveTelemetryAnalytics().then(setAnalytics);
      setCheckoutError(
        err instanceof Error
          ? err.message
          : 'No pudimos procesar tu reserva en este momento.'
      );
      // Resetea la telemetría tras el bloqueo para permitir un reintento manual limpio
      // y refresca de inmediato el contador de bots bloqueados en VelozTix Pro
      resetSessionTelemetry();
      setAnalytics(getAudienceAnalytics());
      void refreshAnalyticsLive();
    } finally {
      setIsProcessing(false);
    }
  };

  // Secuencia 2: Captura Exitosa y Emisión de Boleto Digital
  const handleConfirmPayment = async () => {
    if (!activeOrder) return;
    setIsProcessing(true);
    try {
      const confirmed = await confirmTicketOrderPayment(activeOrder.id);
      setActiveOrder(confirmed);
      await fetchLiveEvents();
      await loadOrdersPage(ordersPage, ordersFilter);
      await loadReconciliationPage(reconciliationPage);
      refreshStoreViews();
      setBuyerStep('ticket_issued');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } finally {
      setIsProcessing(false);
    }
  };

  // Secuencia 3a: Expiración TTL (05:00 / 300s) -> Pasa orden a REVERSED pero MANTIENE Soft-Lock de 20 min descontado del stock público
  const handleExpireOrder = useCallback(() => {
    if (!activeOrder) return;
    void expireTicketOrderKeepHold(activeOrder.id).then(() => {
      enforceZeroPersistentPiiStorage();
      refreshStoreViews();
      void loadOrdersPage(ordersPage, ordersFilter);
      void loadReconciliationPage(reconciliationPage);
    });
  }, [
    activeOrder,
    loadOrdersPage,
    loadReconciliationPage,
    ordersFilter,
    ordersPage,
    reconciliationPage,
    refreshStoreViews,
  ]);

  // Secuencia 3b: Reintento Ágil al Expirar -> Conserva selectedEventId y ticketQty sin persistir PII en localStorage
  const handleRetryNewOrder = useCallback(() => {
    setActiveOrder(null);
    setCheckoutError(null);
    setCheckoutForm(createEmptyCheckoutFormState());
    enforceZeroPersistentPiiStorage();
    resetSessionTelemetry();
    refreshStoreViews();
    setBuyerStep('checkout');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, [refreshStoreViews, resetSessionTelemetry]);

  // Secuencia 3c: Cancelación voluntaria hacia la cartelera
  const handleCancelToCatalog = useCallback(() => {
    if (activeOrder && activeOrder.status !== 'cancelled') {
      cancelOrReverseTicketOrder(activeOrder.id);
    }
    setActiveOrder(null);
    setSelectedEventId(null);
    setCheckoutForm(createEmptyCheckoutFormState());
    enforceZeroPersistentPiiStorage();
    resetSessionTelemetry();
    refreshStoreViews();
    fetchLiveEvents().then(() => refreshStoreViews());
    void loadOrdersPage(ordersPage, ordersFilter);
    void loadReconciliationPage(reconciliationPage);
    setCatalogNotice(
      'Tu reserva ha sido cancelada y el cupo fue liberado.'
    );
    setBuyerStep('catalog');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, [
    activeOrder,
    loadOrdersPage,
    loadReconciliationPage,
    ordersFilter,
    ordersPage,
    reconciliationPage,
    refreshStoreViews,
    resetSessionTelemetry,
  ]);

  const handleFinishTicketFlow = () => {
    setActiveOrder(null);
    setSelectedEventId(null);
    setCheckoutForm(createEmptyCheckoutFormState());
    enforceZeroPersistentPiiStorage();
    resetSessionTelemetry();
    setBuyerStep('catalog');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  // Acciones desde el Portal Organizador
  const handleCreateNewEvent = (input: CreateNewEventInput) => {
    createOrganizerEvent(input);
    refreshStoreViews();
  };

  const handleManualConfirmFromOrganizer = async (orderId: string) => {
    await confirmTicketOrderPayment(orderId);
    if (activeOrder?.id === orderId) {
      const updated = getAllOrders().find((o) => o.id === orderId) || null;
      setActiveOrder(updated);
    }
    await loadOrdersPage(ordersPage, ordersFilter);
    await loadReconciliationPage(reconciliationPage);
    refreshStoreViews();
  };

  const handleManualCancelFromOrganizer = (orderId: string) => {
    cancelOrReverseTicketOrder(orderId);
    if (activeOrder?.id === orderId) {
      setActiveOrder(null);
      setBuyerStep('catalog');
    }
    refreshStoreViews();
    void loadOrdersPage(ordersPage, ordersFilter);
    void loadReconciliationPage(reconciliationPage);
  };

  const handleRunReconciliation = async () => {
    await runCommercialReconciliation();
    await fetchLiveEvents();
    await loadOrdersPage(ordersPage, ordersFilter);
    await loadReconciliationPage(1);
    setEvents(getEventsCatalog());
    const nextAnalytics = await fetchLiveTelemetryAnalytics();
    setAnalytics(nextAnalytics);
  };

  const handleChangeOrderFilter = (nextFilter: OrderListFilter) => {
    setOrdersFilter(nextFilter);
    void loadOrdersPage(1, nextFilter);
  };

  const handleChangeOrdersPage = (nextPage: number) => {
    void loadOrdersPage(nextPage, ordersFilter);
  };

  const handleChangeReconciliationPage = (nextPage: number) => {
    void loadReconciliationPage(nextPage);
  };

  const handlePreviewEventFromOrganizer = (ev: EventItem) => {
    setActiveRole('buyer');
    handleSelectEvent(ev);
  };

  const handleSimulateSoldOut = async (eventId: string) => {
    await simulateEventSoldOut(eventId);
    refreshStoreViews();
  };

  const handleRestockEvent = async (eventId: string) => {
    await restockEventToOriginal(eventId);
    refreshStoreViews();
  };

  return (
    <div className="min-h-screen flex flex-col">
      <Navbar
        activeRole={activeRole}
        onChangeRole={(role) => {
          setActiveRole(role);
          if (role === 'organizer') {
            void refreshAnalyticsLive();
            fetchLiveEvents().then(() => refreshStoreViews());
            void loadOrdersPage(ordersPage, ordersFilter);
            void loadReconciliationPage(reconciliationPage);
            fetchLiveTelemetryAnalytics().then(setAnalytics);
          }
          window.scrollTo({ top: 0, behavior: 'smooth' });
        }}
        onGoHome={handleGoHome}
      />

      <main className="mx-auto w-full max-w-6xl flex-1 px-4 pt-6 pb-14 sm:px-6 sm:pt-10 sm:pb-16">
        {activeRole === 'buyer' ? (
          <>
            {(buyerStep === 'catalog' || buyerStep === 'event_detail') && (
              <CatalogView
                events={events}
                selectedEvent={
                  buyerStep === 'event_detail' ? selectedEvent : null
                }
                ticketQty={ticketQty}
                onSelectEvent={handleSelectEvent}
                onBackToBillboard={() => {
                  setSelectedEventId(null);
                  setBuyerStep('catalog');
                }}
                onChangeQty={setTicketQty}
                onBuyTickets={handleStartCheckout}
                noticeMessage={catalogNotice}
                onDismissNotice={() => setCatalogNotice(null)}
                bcvRate={bcvRate}
              />
            )}

            {buyerStep === 'checkout' && selectedEvent && (
              <BuyerCheckoutView
                event={selectedEvent}
                quantity={ticketQty}
                form={checkoutForm}
                onChangeForm={setCheckoutForm}
                onFieldFocus={recordFieldFocus}
                onFieldKeyDown={recordFieldKeyDown}
                onFieldPaste={recordFieldPaste}
                onFieldChange={recordFieldChange}
                onFieldBlur={recordFieldBlur}
                suspiciousFields={suspiciousFields}
                onBack={() => setBuyerStep('event_detail')}
                onGenerateOrder={handleGeneratePaymentOrder}
                isSubmitting={isProcessing}
                errorMessage={checkoutError}
                bcvRate={bcvRate}
              />
            )}

            {buyerStep === 'payment_qr' && activeOrder && (
              <PaymentQRView
                order={activeOrder}
                onConfirmPayment={handleConfirmPayment}
                onExpireOrder={handleExpireOrder}
                onRetryNewOrder={handleRetryNewOrder}
                onCancelToCatalog={handleCancelToCatalog}
                isProcessing={isProcessing}
                bcvRate={bcvRate}
              />
            )}

            {buyerStep === 'ticket_issued' && activeOrder && (
              <TicketSuccessView
                order={activeOrder}
                onExploreMoreEvents={handleFinishTicketFlow}
              />
            )}
          </>
        ) : (
          <OrganizerPortalView
            events={events}
            orders={orders}
            reconciliation={reconciliation}
            analytics={analytics}
            bcvRate={bcvRate}
            ordersFilter={ordersFilter}
            ordersPagination={ordersPagination}
            ordersTotalCount={ordersTotalCount}
            onChangeOrderFilter={handleChangeOrderFilter}
            onChangeOrdersPage={handleChangeOrdersPage}
            onChangeReconciliationPage={handleChangeReconciliationPage}
            onCreateEvent={handleCreateNewEvent}
            onConfirmOrderManually={handleManualConfirmFromOrganizer}
            onCancelOrderManually={handleManualCancelFromOrganizer}
            onExecuteReconciliation={handleRunReconciliation}
            onPreviewEventAsBuyer={handlePreviewEventFromOrganizer}
            onSimulateSoldOut={handleSimulateSoldOut}
            onRestockEvent={handleRestockEvent}
            onRefreshAnalytics={refreshAnalyticsLive}
            onTicketRedeemed={() => {
              void loadOrdersPage(ordersPage, ordersFilter);
              void refreshAnalyticsLive();
            }}
          />
        )}
      </main>

      <footer className="border-t border-white/[0.08] bg-zinc-950/80 py-6">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 text-xs text-zinc-500 sm:px-6">
          <span>
            © 2026 <strong className="text-zinc-300">VelozTix</strong> · Boletería
            ágil para eventos independientes
          </span>
          <span>Pagos instantáneos vía Pago Móvil · Entradas digitales con QR</span>
        </div>
      </footer>
    </div>
  );
}

export default App;
