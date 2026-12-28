package user

import (
	"net/http"
	"strconv"

	"laynot/backend/internal/auth"
	"laynot/backend/internal/httpx"
)

type Handlers struct {
	svc        *Service
	trustProxy bool
}

func NewHandlers(svc *Service, trustProxy bool) *Handlers {
	return &Handlers{svc: svc, trustProxy: trustProxy}
}

// Mount registers the routes. requireUser and requireAdmin wrap the protected ones.
func (h *Handlers) Mount(mux *http.ServeMux, requireUser, requireAdmin func(http.Handler) http.Handler) {
	public := func(pattern string, fn httpx.HandlerFunc) { mux.Handle(pattern, httpx.Handle(fn)) }
	user := func(pattern string, fn httpx.HandlerFunc) { mux.Handle(pattern, requireUser(httpx.Handle(fn))) }
	admin := func(pattern string, fn httpx.HandlerFunc) {
		mux.Handle(pattern, requireUser(requireAdmin(httpx.Handle(fn))))
	}

	public("POST /v1/auth/telegram", h.loginTelegram)
	public("POST /v1/auth/otp/request", h.requestOTP)
	public("POST /v1/auth/otp/verify", h.verifyOTP)
	public("POST /v1/auth/password", h.loginPassword)
	public("POST /v1/auth/refresh", h.refresh)
	public("POST /v1/auth/logout", h.logout)

	user("GET /v1/me", h.me)
	user("PATCH /v1/me", h.updateMe)
	user("DELETE /v1/me", h.deleteMe)
	user("POST /v1/me/phone/request", h.requestLink)
	user("POST /v1/me/phone/verify", h.verifyLink)

	// Editors and admins only: anyone else is refused by the service.
	user("PUT /v1/me/password", h.setOwnPassword)

	// Called by our Telegram bot only, never by the app.
	public("POST /v1/internal/telegram/contact", h.telegramContact)
	public("POST /v1/internal/telegram/phones", h.telegramPhones)

	admin("GET /v1/admin/users", h.adminList)
	admin("PATCH /v1/admin/users/{id}", h.adminUpdate)
	admin("PUT /v1/admin/users/{id}/login", h.adminSetLogin)
	admin("DELETE /v1/admin/users/{id}/login", h.adminRemoveLogin)
}

func (h *Handlers) loginTelegram(w http.ResponseWriter, r *http.Request) error {
	var body struct {
		InitData string `json:"initData"`
	}
	if err := httpx.Decode(r, &body); err != nil {
		return err
	}
	sess, err := h.svc.LoginTelegram(r.Context(), body.InitData, r.UserAgent())
	if err != nil {
		return err
	}
	return httpx.OK(w, sess)
}

type phoneBody struct {
	Phone string `json:"phone"`
}

type phoneCodeBody struct {
	Phone string `json:"phone"`
	Code  string `json:"code"`
}

func (h *Handlers) requestOTP(w http.ResponseWriter, r *http.Request) error {
	var body phoneBody
	if err := httpx.Decode(r, &body); err != nil {
		return err
	}
	if err := h.svc.RequestOTP(r.Context(), body.Phone, "login", httpx.ClientIP(r, h.trustProxy)); err != nil {
		return err
	}
	return httpx.NoContent(w)
}

func (h *Handlers) verifyOTP(w http.ResponseWriter, r *http.Request) error {
	var body phoneCodeBody
	if err := httpx.Decode(r, &body); err != nil {
		return err
	}
	sess, err := h.svc.LoginPhone(r.Context(), body.Phone, body.Code, r.UserAgent())
	if err != nil {
		return err
	}
	return httpx.OK(w, sess)
}

type refreshBody struct {
	RefreshToken string `json:"refreshToken"`
}

func (h *Handlers) refresh(w http.ResponseWriter, r *http.Request) error {
	var body refreshBody
	if err := httpx.Decode(r, &body); err != nil {
		return err
	}
	sess, err := h.svc.Refresh(r.Context(), body.RefreshToken, r.UserAgent())
	if err != nil {
		return err
	}
	return httpx.OK(w, sess)
}

func (h *Handlers) logout(w http.ResponseWriter, r *http.Request) error {
	var body refreshBody
	if err := httpx.Decode(r, &body); err != nil {
		return err
	}
	if err := h.svc.Logout(r.Context(), body.RefreshToken); err != nil {
		return err
	}
	return httpx.NoContent(w)
}

func (h *Handlers) me(w http.ResponseWriter, r *http.Request) error {
	u, err := h.svc.Get(r.Context(), auth.MustPrincipal(r.Context()).UserID)
	if err != nil {
		return err
	}
	return httpx.OK(w, u)
}

func (h *Handlers) updateMe(w http.ResponseWriter, r *http.Request) error {
	var body ProfilePatch
	if err := httpx.Decode(r, &body); err != nil {
		return err
	}
	u, err := h.svc.UpdateProfile(r.Context(), auth.MustPrincipal(r.Context()).UserID, body)
	if err != nil {
		return err
	}
	return httpx.OK(w, u)
}

func (h *Handlers) deleteMe(w http.ResponseWriter, r *http.Request) error {
	if err := h.svc.Delete(r.Context(), auth.MustPrincipal(r.Context()).UserID); err != nil {
		return err
	}
	return httpx.NoContent(w)
}

func (h *Handlers) requestLink(w http.ResponseWriter, r *http.Request) error {
	var body phoneBody
	if err := httpx.Decode(r, &body); err != nil {
		return err
	}
	p := auth.MustPrincipal(r.Context())
	if err := h.svc.RequestLinkOTP(r.Context(), p.UserID, body.Phone, httpx.ClientIP(r, h.trustProxy)); err != nil {
		return err
	}
	return httpx.NoContent(w)
}

func (h *Handlers) verifyLink(w http.ResponseWriter, r *http.Request) error {
	var body phoneCodeBody
	if err := httpx.Decode(r, &body); err != nil {
		return err
	}
	p := auth.MustPrincipal(r.Context())
	sess, err := h.svc.LinkPhone(r.Context(), p.UserID, body.Phone, body.Code, r.UserAgent())
	if err != nil {
		return err
	}
	return httpx.OK(w, sess)
}

// telegramContact takes a phone number from the bot, which got it from Telegram itself. The app must never
// be able to call this: it would let a player claim any number.
func (h *Handlers) telegramContact(w http.ResponseWriter, r *http.Request) error {
	if err := auth.CheckBotSecret(r, h.svc.cfg.BotAPISecret); err != nil {
		return err
	}
	var body struct {
		TelegramID   int64  `json:"telegramId"`
		Phone        string `json:"phone"`
		Username     string `json:"username"`
		FirstName    string `json:"firstName"`
		LastName     string `json:"lastName"`
		LanguageCode string `json:"languageCode"`
	}
	if err := httpx.Decode(r, &body); err != nil {
		return err
	}
	outcome, err := h.svc.LinkTelegramContact(r.Context(), TelegramPerson{
		ID: body.TelegramID, Username: body.Username, FirstName: body.FirstName, LastName: body.LastName, LanguageCode: body.LanguageCode,
	}, body.Phone)
	if err != nil {
		return err
	}
	return httpx.OK(w, map[string]string{"status": outcome})
}

// telegramPhones tells the bot which of these players already shared a phone number.
func (h *Handlers) telegramPhones(w http.ResponseWriter, r *http.Request) error {
	if err := auth.CheckBotSecret(r, h.svc.cfg.BotAPISecret); err != nil {
		return err
	}
	var body struct {
		TelegramIDs []int64 `json:"telegramIds"`
	}
	if err := httpx.Decode(r, &body); err != nil {
		return err
	}
	if len(body.TelegramIDs) > 500 {
		return httpx.BadRequest("too_many", "at most 500 ids at a time")
	}
	ids, err := h.svc.TelegramIDsWithPhone(r.Context(), body.TelegramIDs)
	if err != nil {
		return err
	}
	return httpx.OK(w, map[string]any{"withPhone": ids})
}

func (h *Handlers) adminList(w http.ResponseWriter, r *http.Request) error {
	page, _ := strconv.Atoi(r.URL.Query().Get("page"))
	users, err := h.svc.List(r.Context(), r.URL.Query().Get("q"), page)
	if err != nil {
		return err
	}
	return httpx.OK(w, map[string]any{"users": users, "page": max(page, 1)})
}

func (h *Handlers) adminUpdate(w http.ResponseWriter, r *http.Request) error {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil {
		return httpx.NotFound("user not found")
	}
	var body AdminPatch
	if err := httpx.Decode(r, &body); err != nil {
		return err
	}
	u, err := h.svc.AdminUpdate(r.Context(), auth.MustPrincipal(r.Context()), id, body)
	if err != nil {
		return err
	}
	return httpx.OK(w, u)
}

func (h *Handlers) loginPassword(w http.ResponseWriter, r *http.Request) error {
	var body loginBody
	if err := httpx.Decode(r, &body); err != nil {
		return err
	}
	sess, err := h.svc.LoginPassword(r.Context(), body.Username, body.Password, httpx.ClientIP(r, h.trustProxy), r.UserAgent())
	if err != nil {
		return err
	}
	return httpx.OK(w, sess)
}

type loginBody struct {
	Username string `json:"username"`
	Password string `json:"password"`
}

func (h *Handlers) setOwnPassword(w http.ResponseWriter, r *http.Request) error {
	p := auth.MustPrincipal(r.Context())
	if p.Role != auth.RoleEditor && p.Role != auth.RoleAdmin {
		return httpx.Forbidden("only staff can have a password")
	}
	var body OwnPassword
	if err := httpx.Decode(r, &body); err != nil {
		return err
	}
	sess, err := h.svc.SetOwnPassword(r.Context(), p.UserID, body, httpx.ClientIP(r, h.trustProxy), r.UserAgent())
	if err != nil {
		return err
	}
	return httpx.OK(w, sess)
}

func (h *Handlers) adminSetLogin(w http.ResponseWriter, r *http.Request) error {
	id, err := httpx.PathInt64(r, "id", "user")
	if err != nil {
		return err
	}
	var body loginBody
	if err := httpx.Decode(r, &body); err != nil {
		return err
	}
	u, err := h.svc.SetLogin(r.Context(), auth.MustPrincipal(r.Context()), id, body.Username, body.Password)
	if err != nil {
		return err
	}
	return httpx.OK(w, u)
}

func (h *Handlers) adminRemoveLogin(w http.ResponseWriter, r *http.Request) error {
	id, err := httpx.PathInt64(r, "id", "user")
	if err != nil {
		return err
	}
	u, err := h.svc.RemoveLogin(r.Context(), auth.MustPrincipal(r.Context()), id)
	if err != nil {
		return err
	}
	return httpx.OK(w, u)
}
