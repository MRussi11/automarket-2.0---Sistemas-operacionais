import React, { useEffect, useMemo, useState } from 'react';
import ReactDOM from 'react-dom/client';
import {
  ArrowLeft, ArrowDownLeft, ArrowUpRight, Bell, BellOff, Calendar, Car, Check, CheckCircle2,
  ChevronRight, CircleDollarSign, Gauge, ImagePlus, Inbox, Info, LayoutDashboard, Loader2, Lock,
  LogIn, LogOut, Mail, MapPin, MessageSquare, Pause, Phone, Play, Plus, Search, SlidersHorizontal,
  Tag, User, X, XCircle,
} from 'lucide-react';
import { vehiclesApi, negotiationsApi, notificationsApi, photoUrl } from './api';
import './styles.css';

/* ---------------------------------------------------------------- helpers visuais */
const brl = (n) => (Number(n) || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: 0 });
const km = (n) => `${(Number(n) || 0).toLocaleString('pt-BR')} km`;
const initials = (name = '') => name.split(' ').filter(Boolean).slice(0, 2).map((p) => p[0]).join('').toUpperCase() || 'U';
const when = (iso) => {
  if (!iso) return '';
  const d = new Date(iso); const s = (Date.now() - d.getTime()) / 1000;
  if (s < 60) return 'agora';
  if (s < 3600) return `há ${Math.floor(s / 60)} min`;
  if (s < 86400) return `há ${Math.floor(s / 3600)} h`;
  return d.toLocaleDateString('pt-BR', { day: '2-digit', month: 'short' });
};

const AD_STATUS = {
  ATIVO: ['Disponível', 'ok'], RESERVADO: ['Reservado', 'warn'], VENDIDO: ['Vendido', 'neutral'], PAUSADO: ['Pausado', 'neutral'],
};
const PROP_STATUS = {
  PROCESSING: ['Processando', 'warn'], PENDING: ['Aguardando vendedor', 'warn'], ACCEPTED: ['Aceita', 'ok'],
  REJECTED: ['Recusada', 'bad'], FAILED: ['Cancelada', 'bad'], EXPIRED: ['Expirada', 'neutral'],
};
const NOTIF_STYLE = {
  NOVA_PROPOSTA: [Inbox, ''], PROPOSTA_ACEITA: [CheckCircle2, 'ok'], PROPOSTA_RECUSADA: [XCircle, 'bad'],
  NEGOCIACAO_CANCELADA: [XCircle, 'bad'], RESERVA_EXPIRADA: [Bell, ''],
};
const Pill = ({ map, value }) => {
  const [label, tone] = map[value] || [value, 'neutral'];
  return <span className={`pill ${tone}`}>{label}</span>;
};
const Field = ({ label, icon: Icon, className = '', children }) => (
  <div className={`field ${className}`}>
    {label && <label>{label}</label>}
    <div className="input-wrap">{Icon && <Icon size={16} />}{children}</div>
  </div>
);
const Empty = ({ icon: Icon, children }) => (
  <div className="empty"><Icon size={36} strokeWidth={1.5} /><span>{children}</span></div>
);

function App() {
  const [user, setUser] = useState(() => JSON.parse(localStorage.getItem('user') || 'null'));
  const [tab, setTab] = useState('catalog');
  const [vehicles, setVehicles] = useState([]);
  const [myVehicles, setMyVehicles] = useState([]);
  const [proposals, setProposals] = useState([]);
  const [notifications, setNotifications] = useState([]);
  const [selectedVehicle, setSelectedVehicle] = useState(null);
  const [filters, setFilters] = useState({ brand: '', model: '', maxPrice: '' });
  const [query, setQuery] = useState('');

  // Auth form
  const [isRegister, setIsRegister] = useState(false);
  const [authForm, setAuthForm] = useState({ name: '', email: '', password: '', phone: '' });
  const [authError, setAuthError] = useState('');

  // Proposal form (R3)
  const [offerAmount, setOfferAmount] = useState('');
  const [offerMessage, setOfferMessage] = useState('');
  const [sagaFeedback, setSagaFeedback] = useState('');
  const [sagaState, setSagaState] = useState('');   // '' | 'run' | 'ok' | 'bad'

  // New Ad form
  const [adForm, setAdForm] = useState({
    brand: '', model: '', year: 2023, mileage: 15000, price: 85000, city: 'Blumenau', description: ''
  });
  const [adImage, setAdImage] = useState(null);
  const [toast, setToast] = useState(null);

  const showToast = (text, tone = '') => {
    setToast({ text, tone });
    setTimeout(() => setToast(null), 3200);
  };

  const loadCatalog = async () => {
    const params = {};
    if (filters.brand) params.brand = filters.brand;
    if (filters.model) params.model = filters.model;
    if (filters.maxPrice) params.maxPrice = filters.maxPrice;
    const { data } = await vehiclesApi.get('/api/vehicles', { params });
    setVehicles(data);
  };

  const loadPrivateData = async () => {
    if (!user) return;
    const [mineRes, propRes, notifRes] = await Promise.all([
      vehiclesApi.get('/api/vehicles/mine'),
      negotiationsApi.get('/proposals'),
      notificationsApi.get('/notifications')
    ]);
    setMyVehicles(mineRes.data);
    setProposals(propRes.data);
    setNotifications(notifRes.data);
  };

  useEffect(() => { loadCatalog().catch(() => {}); }, []);
  useEffect(() => {
    if (!user) return;
    loadPrivateData().catch(() => {});
    const timer = setInterval(() => {
      notificationsApi.get('/notifications').then(r => setNotifications(r.data)).catch(() => {});
    }, 4000);
    return () => clearInterval(timer);
  }, [user]);

  const handleAuth = async (e) => {
    e.preventDefault();
    setAuthError('');
    const url = isRegister ? '/api/auth/register' : '/api/auth/login';
    try {
      const { data } = await vehiclesApi.post(url, authForm);
      localStorage.setItem('token', data.token);
      localStorage.setItem('user', JSON.stringify(data.user));
      setUser(data.user);
      setTab('catalog');
    } catch (err) {
      setAuthError(err?.response?.data?.error || err?.response?.data?.message || 'Não foi possível entrar. Verifique os dados.');
    }
  };

  const logout = () => {
    localStorage.clear();
    setUser(null);
    setTab('catalog');
  };

  // R3: API Assíncrona (202 Accepted + Polling do operationId)
  const sendProposal = async (e) => {
    e.preventDefault();
    setSagaState('run');
    setSagaFeedback('Enviando proposta...');
    try {
      const { data } = await negotiationsApi.post('/proposals', {
        vehicleId: selectedVehicle.id,
        amount: parseFloat(offerAmount),
        message: offerMessage
      });
      const opId = data.operationId;
      setSagaFeedback(`202 Accepted — operação ${opId} em processamento (reserva + sinal)...`);
      const poll = setInterval(async () => {
        const statusRes = await negotiationsApi.get(`/proposals/status/${opId}`);
        if (statusRes.data.status === 'COMPLETED') {
          clearInterval(poll);
          setSagaState('ok');
          setSagaFeedback('Veículo reservado, sinal pago e proposta enviada ao vendedor!');
          loadPrivateData();
          loadCatalog();
        } else if (statusRes.data.status === 'FAILED') {
          clearInterval(poll);
          setSagaState('bad');
          setSagaFeedback(`Saga compensada: ${statusRes.data.error}`);
        }
      }, 1000);
    } catch (err) {
      setSagaState('bad');
      setSagaFeedback(err?.response?.data?.detail || 'Não foi possível enviar a proposta.');
    }
  };

  const createAd = async (e) => {
    e.preventDefault();
    const formData = new FormData();
    formData.append('vehicle', new Blob([JSON.stringify(adForm)], { type: 'application/json' }));
    if (adImage) formData.append('images', adImage);
    try {
      await vehiclesApi.post('/api/vehicles', formData, {
        headers: { 'Content-Type': 'multipart/form-data' }
      });
      setAdImage(null);
      loadCatalog();
      loadPrivateData();
      showToast('Anúncio publicado');
    } catch {
      showToast('Não foi possível publicar o anúncio', 'bad');
    }
  };

  const toggleAdStatus = async (ad) => {
    const next = ad.status === 'ATIVO' ? 'PAUSADO' : 'ATIVO';
    await vehiclesApi.patch(`/api/vehicles/${ad.id}/status`, { status: next });
    loadPrivateData();
    loadCatalog();
  };

  const decideProposal = async (propId, action) => {
    await negotiationsApi.post(`/proposals/${propId}/${action}`, { reason: 'Decisão via Dashboard' });
    showToast(action === 'accept' ? 'Proposta aceita' : 'Proposta recusada');
    setTimeout(() => { loadPrivateData(); loadCatalog(); }, 800);
  };

  /* ---------------------------------------------------------------- navegação */
  const go = (t) => { setSelectedVehicle(null); setTab(t); window.scrollTo({ top: 0 }); };
  const openVehicle = (v) => {
    setSelectedVehicle(v); setOfferAmount(v.price); setOfferMessage(''); setSagaFeedback(''); setSagaState('');
    setTab('catalog'); window.scrollTo({ top: 0 });
  };
  const clearFilters = () => setFilters({ brand: '', model: '', maxPrice: '' });

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? vehicles.filter((v) => `${v.brand} ${v.model} ${v.city}`.toLowerCase().includes(q)) : vehicles;
  }, [vehicles, query]);

  const received = proposals.filter((p) => user && p.sellerId === user.id);
  const pending = received.filter((p) => p.status === 'PENDING').length;
  const unread = notifications.length;

  const navItems = user
    ? [['catalog', 'Comprar', Car], ['dashboard', 'Painel', LayoutDashboard], ['notifications', 'Avisos', Bell]]
    : [['catalog', 'Comprar', Car], ['auth', 'Entrar', LogIn]];

  return (
    <>
      {/* ------------------------------------------------ topo */}
      <header className="topbar">
        <div className="topbar-inner">
          <button className="brand" onClick={() => go('catalog')}>
            <span className="brand-mark"><Car size={18} /></span>
            AutoMarket <small>2.0</small>
          </button>

          <div className="top-search">
            <Search size={17} />
            <input
              placeholder="Buscar marca, modelo ou cidade"
              value={query}
              onChange={(e) => { setQuery(e.target.value); if (tab !== 'catalog' || selectedVehicle) go('catalog'); }}
            />
          </div>

          <nav className="nav">
            <button className={`nav-btn ${tab === 'catalog' ? 'active' : ''}`} onClick={() => go('catalog')}>
              <Car size={18} /> Comprar
            </button>
            {user ? (
              <>
                <button className={`nav-btn ${tab === 'dashboard' ? 'active' : ''}`} onClick={() => go('dashboard')}>
                  <LayoutDashboard size={18} /> Painel
                </button>
                <button className={`nav-btn ${tab === 'notifications' ? 'active' : ''}`} onClick={() => go('notifications')} aria-label="Notificações">
                  <Bell size={18} />
                  {unread > 0 && <span className="badge">{unread}</span>}
                </button>
                <button className="nav-btn" onClick={logout} title="Sair">
                  <span className="avatar">{initials(user.name)}</span>
                  <LogOut size={16} />
                </button>
              </>
            ) : (
              <button className="btn btn-dark btn-sm" onClick={() => go('auth')}>
                <LogIn size={16} /> Entrar
              </button>
            )}
          </nav>
        </div>
      </header>

      <main className="page">
        {/* ------------------------------------------------ login / cadastro */}
        {tab === 'auth' && (
          <section className="panel auth">
            <div className="auth-head">
              <div className="brand-mark"><Car size={22} /></div>
              <h1>{isRegister ? 'Crie sua conta' : 'Bem-vindo de volta'}</h1>
              <p>{isRegister ? 'Anuncie e negocie veículos com segurança.' : 'Entre para negociar e acompanhar propostas.'}</p>
            </div>
            <div className="segmented">
              <button type="button" className={!isRegister ? 'on' : ''} onClick={() => { setIsRegister(false); setAuthError(''); }}>Entrar</button>
              <button type="button" className={isRegister ? 'on' : ''} onClick={() => { setIsRegister(true); setAuthError(''); }}>Criar conta</button>
            </div>
            <form onSubmit={handleAuth}>
              {isRegister && (
                <>
                  <Field label="Nome" icon={User}>
                    <input className="input" required value={authForm.name} onChange={e => setAuthForm({ ...authForm, name: e.target.value })} />
                  </Field>
                  <Field label="Telefone" icon={Phone}>
                    <input className="input" value={authForm.phone} onChange={e => setAuthForm({ ...authForm, phone: e.target.value })} />
                  </Field>
                </>
              )}
              <Field label="E-mail" icon={Mail}>
                <input className="input" type="email" required value={authForm.email} onChange={e => setAuthForm({ ...authForm, email: e.target.value })} />
              </Field>
              <Field label="Senha" icon={Lock}>
                <input className="input" type="password" required value={authForm.password} onChange={e => setAuthForm({ ...authForm, password: e.target.value })} />
              </Field>
              {authError && <div className="saga bad" style={{ margin: 0 }}><XCircle size={16} />{authError}</div>}
              <button type="submit" className="btn btn-dark">
                {isRegister ? 'Criar conta' : 'Entrar'} <ChevronRight size={16} />
              </button>
            </form>
          </section>
        )}

        {/* ------------------------------------------------ catálogo */}
        {tab === 'catalog' && !selectedVehicle && (
          <>
            <div className="page-head">
              <div>
                <h1>Veículos à venda</h1>
                <p>Reserva garantida e sinal protegido em cada negociação.</p>
              </div>
            </div>
            <div className="catalog">
              <aside className="panel filters">
                <div className="panel-title"><SlidersHorizontal size={17} /> Filtros</div>
                <div className="filters-body">
                  <Field label="Marca">
                    <input className="input" placeholder="Todas" value={filters.brand} onChange={e => setFilters({ ...filters, brand: e.target.value })} />
                  </Field>
                  <Field label="Modelo">
                    <input className="input" placeholder="Todos" value={filters.model} onChange={e => setFilters({ ...filters, model: e.target.value })} />
                  </Field>
                  <Field label="Preço máximo">
                    <input className="input" type="number" placeholder="Sem limite" value={filters.maxPrice} onChange={e => setFilters({ ...filters, maxPrice: e.target.value })} />
                  </Field>
                  <button className="btn btn-dark" onClick={() => loadCatalog()}><Search size={16} /> Buscar</button>
                </div>
                <button className="btn btn-text filters-clear" onClick={clearFilters}>Limpar filtros</button>
              </aside>

              <section>
                <div className="results-bar">
                  <span><strong>{shown.length}</strong> {shown.length === 1 ? 'veículo encontrado' : 'veículos encontrados'}</span>
                </div>
                {shown.length === 0 ? (
                  <div className="panel"><Empty icon={Car}>Nenhum veículo corresponde à busca.</Empty></div>
                ) : (
                  <div className="grid">
                    {shown.map(v => (
                      <button key={v.id} className="card" onClick={() => openVehicle(v)}>
                        <div className="card-media">
                          {v.images?.[0]
                            ? <img src={photoUrl(v.images[0])} alt={`${v.brand} ${v.model}`} loading="lazy" />
                            : <div className="no-photo"><Car size={32} strokeWidth={1.5} /></div>}
                          {v.status !== 'ATIVO' && <Pill map={AD_STATUS} value={v.status} />}
                        </div>
                        <div className="card-body">
                          <span className="card-brand">{v.brand}</span>
                          <span className="card-title">{v.model}</span>
                          <span className="card-price">{brl(v.price)}</span>
                          <div className="card-meta">
                            <span><Calendar size={14} />{v.year}</span>
                            <span><Gauge size={14} />{km(v.mileage)}</span>
                          </div>
                          <span className="card-loc"><MapPin size={13} />{v.city || '—'}</span>
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </section>
            </div>
          </>
        )}

        {/* ------------------------------------------------ detalhe + proposta */}
        {tab === 'catalog' && selectedVehicle && (
          <>
            <div className="crumbs">
              <button className="btn btn-text" style={{ paddingLeft: 0 }} onClick={() => setSelectedVehicle(null)}>
                <ArrowLeft size={16} /> Voltar aos resultados
              </button>
            </div>
            <div className="detail">
              <section className="panel gallery">
                <div className="gallery-main">
                  {selectedVehicle.images?.[0]
                    ? <img src={photoUrl(selectedVehicle.images[0])} alt={`${selectedVehicle.brand} ${selectedVehicle.model}`} />
                    : <div className="no-photo"><Car size={48} strokeWidth={1.25} /></div>}
                </div>
                <dl className="specs" style={{ margin: 0 }}>
                  <div className="spec"><dt><Calendar size={13} />Ano</dt><dd>{selectedVehicle.year}</dd></div>
                  <div className="spec"><dt><Gauge size={13} />Quilometragem</dt><dd>{km(selectedVehicle.mileage)}</dd></div>
                  <div className="spec"><dt><MapPin size={13} />Cidade</dt><dd>{selectedVehicle.city || '—'}</dd></div>
                  <div className="spec"><dt><Tag size={13} />Marca</dt><dd>{selectedVehicle.brand}</dd></div>
                  <div className="spec"><dt><Car size={13} />Modelo</dt><dd>{selectedVehicle.model}</dd></div>
                  <div className="spec"><dt><Info size={13} />Situação</dt><dd><Pill map={AD_STATUS} value={selectedVehicle.status} /></dd></div>
                </dl>
                {selectedVehicle.description && (
                  <div className="desc"><h3>Sobre o veículo</h3><p>{selectedVehicle.description}</p></div>
                )}
              </section>

              <aside className="panel offer">
                <div className="offer-head">
                  <div className="card-brand">{selectedVehicle.brand}</div>
                  <h1>{selectedVehicle.model} {selectedVehicle.year}</h1>
                  <div className="offer-price">{brl(selectedVehicle.price)}</div>
                </div>
                <div className="seller">
                  <span className="avatar" style={{ width: 36, height: 36 }}>{initials(selectedVehicle.sellerName)}</span>
                  <div><small>Vendedor</small>{selectedVehicle.sellerName || '—'}</div>
                </div>

                {user ? (
                  <form onSubmit={sendProposal}>
                    <Field label="Sua oferta" icon={CircleDollarSign}>
                      <input className="input" type="number" step="0.01" required value={offerAmount} onChange={e => setOfferAmount(e.target.value)} />
                    </Field>
                    <Field label="Mensagem ao vendedor" icon={MessageSquare}>
                      <input className="input" placeholder="Opcional" value={offerMessage} onChange={e => setOfferMessage(e.target.value)} />
                    </Field>
                    <button type="submit" className="btn btn-primary" disabled={sagaState === 'run'}>
                      {sagaState === 'run' ? <Loader2 size={16} className="spin" /> : <ArrowUpRight size={16} />}
                      Enviar proposta
                    </button>
                    <p className="hint"><Lock size={14} />O veículo fica reservado para você e um sinal de 10% é cobrado. Se algo falhar, a reserva é desfeita e o sinal estornado.</p>
                  </form>
                ) : (
                  <div className="login-cta">
                    <span>Entre para enviar uma proposta.</span>
                    <button className="btn btn-dark" onClick={() => go('auth')}><LogIn size={16} /> Entrar</button>
                  </div>
                )}

                {sagaFeedback && (
                  <div className={`saga ${sagaState === 'ok' ? 'ok' : sagaState === 'bad' ? 'bad' : ''}`}>
                    {sagaState === 'ok' ? <CheckCircle2 size={18} /> : sagaState === 'bad' ? <XCircle size={18} /> : <Loader2 size={18} className="spin" />}
                    <span>{sagaFeedback}</span>
                  </div>
                )}
              </aside>
            </div>
          </>
        )}

        {/* ------------------------------------------------ painel */}
        {tab === 'dashboard' && user && (
          <>
            <div className="page-head">
              <div>
                <h1>Olá, {user.name?.split(' ')[0]}</h1>
                <p>Seus anúncios e negociações em um só lugar.</p>
              </div>
            </div>

            <div className="stats">
              <div className="panel stat"><span className="stat-icon"><Car size={18} /></span><div><b>{myVehicles.length}</b><span>Anúncios</span></div></div>
              <div className="panel stat"><span className="stat-icon"><Inbox size={18} /></span><div><b>{pending}</b><span>Aguardando você</span></div></div>
              <div className="panel stat"><span className="stat-icon"><ArrowUpRight size={18} /></span><div><b>{proposals.length - received.length}</b><span>Propostas enviadas</span></div></div>
              <div className="panel stat"><span className="stat-icon"><CheckCircle2 size={18} /></span><div><b>{myVehicles.filter(v => v.status === 'VENDIDO').length}</b><span>Vendidos</span></div></div>
            </div>

            <div className="dash">
              <section className="panel panel-pad full">
                <div className="panel-title"><Plus size={17} /> Novo anúncio</div>
                <form onSubmit={createAd}>
                  <div className="form-grid">
                    <Field label="Marca"><input className="input" required value={adForm.brand} onChange={e => setAdForm({ ...adForm, brand: e.target.value })} /></Field>
                    <Field label="Modelo"><input className="input" required value={adForm.model} onChange={e => setAdForm({ ...adForm, model: e.target.value })} /></Field>
                    <Field label="Ano"><input className="input" type="number" required value={adForm.year} onChange={e => setAdForm({ ...adForm, year: +e.target.value })} /></Field>
                    <Field label="Quilometragem"><input className="input" type="number" required value={adForm.mileage} onChange={e => setAdForm({ ...adForm, mileage: +e.target.value })} /></Field>
                    <Field label="Preço (R$)"><input className="input" type="number" required value={adForm.price} onChange={e => setAdForm({ ...adForm, price: +e.target.value })} /></Field>
                    <Field label="Cidade"><input className="input" value={adForm.city} onChange={e => setAdForm({ ...adForm, city: e.target.value })} /></Field>
                    <Field label="Descrição" className="span-2">
                      <input className="input" placeholder="Estado, opcionais, revisões" value={adForm.description} onChange={e => setAdForm({ ...adForm, description: e.target.value })} />
                    </Field>
                    <div className="field">
                      <label>Foto</label>
                      <label className="upload">
                        <ImagePlus size={18} />
                        <span>{adImage ? adImage.name : 'Selecionar imagem'}</span>
                        <input type="file" accept="image/*" onChange={e => setAdImage(e.target.files[0])} />
                      </label>
                    </div>
                  </div>
                  <div className="form-actions">
                    <button type="submit" className="btn btn-dark"><Check size={16} /> Publicar anúncio</button>
                  </div>
                </form>
              </section>

              <section className="panel panel-pad">
                <div className="panel-title"><Car size={17} /> Meus anúncios</div>
                {myVehicles.length === 0 ? <Empty icon={Car}>Você ainda não publicou anúncios.</Empty> : (
                  <div className="list">
                    {myVehicles.map(ad => (
                      <div key={ad.id} className="row">
                        <div className="row-thumb">{ad.images?.[0] ? <img src={photoUrl(ad.images[0])} alt="" /> : <div className="no-photo"><Car size={18} /></div>}</div>
                        <div className="row-main">
                          <div className="row-title">{ad.brand} {ad.model}</div>
                          <div className="row-sub">{brl(ad.price)} <Pill map={AD_STATUS} value={ad.status} /></div>
                        </div>
                        {ad.status !== 'VENDIDO' && ad.status !== 'RESERVADO' && (
                          <div className="row-actions">
                            <button className="btn btn-ghost btn-sm" onClick={() => toggleAdStatus(ad)}>
                              {ad.status === 'ATIVO' ? <Pause size={15} /> : <Play size={15} />}
                              <span className="label">{ad.status === 'ATIVO' ? 'Pausar' : 'Reativar'}</span>
                            </button>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </section>

              <section className="panel panel-pad">
                <div className="panel-title"><Inbox size={17} /> Propostas</div>
                {proposals.length === 0 ? <Empty icon={Inbox}>Nenhuma proposta por enquanto.</Empty> : (
                  <div className="list">
                    {proposals.map(p => {
                      const mine = p.sellerId === user.id;
                      return (
                        <div key={p.id} className="row">
                          <span className="row-icon" title={mine ? 'Recebida' : 'Enviada'}>
                            {mine ? <ArrowDownLeft size={16} /> : <ArrowUpRight size={16} />}
                          </span>
                          <div className="row-main">
                            <div className="row-title">{p.vehicleTitle || p.vehicleId}</div>
                            <div className="row-sub">
                              {brl(p.amount)} · {mine ? 'recebida' : 'enviada'} <Pill map={PROP_STATUS} value={p.status} />
                            </div>
                            {p.failureReason && <div className="row-sub">{p.failureReason}</div>}
                          </div>
                          {mine && p.status === 'PENDING' && (
                            <div className="row-actions">
                              <button className="btn btn-ghost btn-sm" onClick={() => decideProposal(p.id, 'reject')} aria-label="Recusar">
                                <X size={15} /><span className="label">Recusar</span>
                              </button>
                              <button className="btn btn-primary btn-sm" onClick={() => decideProposal(p.id, 'accept')} aria-label="Aceitar">
                                <Check size={15} /><span className="label">Aceitar</span>
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            </div>
          </>
        )}

        {/* ------------------------------------------------ notificações */}
        {tab === 'notifications' && (
          <>
            <div className="page-head">
              <div><h1>Notificações</h1><p>Atualizações das suas negociações.</p></div>
            </div>
            <section className="panel notif-list">
              {notifications.length === 0 ? <Empty icon={BellOff}>Nenhuma notificação.</Empty> : notifications.map(n => {
                const [Icon, tone] = NOTIF_STYLE[n.type] || [Bell, ''];
                return (
                  <div key={n.id} className="notif">
                    <span className={`notif-icon ${tone}`}><Icon size={17} /></span>
                    <div><p>{n.title}</p><small>{when(n.createdAt)}</small></div>
                  </div>
                );
              })}
            </section>
          </>
        )}
      </main>

      {/* ------------------------------------------------ navegação mobile */}
      <nav className="tabbar">
        {navItems.map(([key, label, Icon]) => (
          <button key={key} className={tab === key ? 'active' : ''} onClick={() => go(key)}>
            <Icon size={20} />
            {key === 'notifications' && unread > 0 && <span className="badge">{unread}</span>}
            {label}
          </button>
        ))}
        {user && <button onClick={logout}><LogOut size={20} />Sair</button>}
      </nav>

      {toast && (
        <div className={`toast ${toast.tone}`}>
          {toast.tone === 'bad' ? <XCircle size={16} /> : <CheckCircle2 size={16} />}{toast.text}
        </div>
      )}
    </>
  );
}

ReactDOM.createRoot(document.getElementById('root')).render(<App />);

export default App;
