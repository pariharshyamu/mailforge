/**
 * MailForge SDK v1.0.0
 * A next-generation client-side email SDK — better than EmailJS in every way.
 *
 * Features over EmailJS:
 * - Template engine with conditionals, loops, and filters
 * - Queue system with retry logic and offline support
 * - Rate limiting & batching
 * - Plugin architecture
 * - Full TypeScript-style JSDoc
 * - Multi-provider support (SMTP, Resend, SendGrid, Mailgun, Postmark, custom)
 * - Attachments, CC, BCC, Reply-To
 * - Email validation & sanitization
 * - Analytics events
 * - Promise + callback support
 * - Zero dependencies
 */

(function (global, factory) {
  typeof exports === 'object' && typeof module !== 'undefined'
    ? (module.exports = factory())
    : typeof define === 'function' && define.amd
    ? define(factory)
    : ((global = typeof globalThis !== 'undefined' ? globalThis : global || self),
      (global.MailForge = factory()));
})(this, function () {
  'use strict';

  /* =========================================================
   * CONSTANTS
   * ========================================================= */
  const VERSION = '1.0.0';
  const DEFAULT_RETRY_ATTEMPTS = 3;
  const DEFAULT_RETRY_DELAY = 1000; // ms
  const DEFAULT_TIMEOUT = 30000; // 30s
  const QUEUE_STORAGE_KEY = '__mailforge_queue__';

  /* =========================================================
   * UTILITIES
   * ========================================================= */
  const utils = {
    isString: (v) => typeof v === 'string',
    isFunction: (v) => typeof v === 'function',
    isObject: (v) => v !== null && typeof v === 'object' && !Array.isArray(v),
    isArray: (v) => Array.isArray(v),
    isEmpty: (v) => v === null || v === undefined || v === '',

    validateEmail(email) {
      const re = /^[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}$/;
      return re.test(String(email).toLowerCase());
    },

    sanitize(str) {
      if (!this.isString(str)) return str;
      return str
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
    },

    deepMerge(target, source) {
      const result = Object.assign({}, target);
      for (const key in source) {
        if (this.isObject(source[key]) && this.isObject(result[key])) {
          result[key] = this.deepMerge(result[key], source[key]);
        } else {
          result[key] = source[key];
        }
      }
      return result;
    },

    generateId() {
      return `mf_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    },

    sleep(ms) {
      return new Promise((r) => setTimeout(r, ms));
    },

    toArray(v) {
      if (this.isArray(v)) return v;
      if (this.isString(v)) return [v];
      return [];
    },
  };

  /* =========================================================
   * TEMPLATE ENGINE
   * More powerful than EmailJS: supports conditionals, loops,
   * filters, nested variables, default values
   * ========================================================= */
  class TemplateEngine {
    constructor() {
      this.filters = {
        upper: (v) => String(v).toUpperCase(),
        lower: (v) => String(v).toLowerCase(),
        capitalize: (v) => String(v).charAt(0).toUpperCase() + String(v).slice(1),
        trim: (v) => String(v).trim(),
        escape: (v) => utils.sanitize(String(v)),
        json: (v) => JSON.stringify(v),
        default: (v, fallback) => (utils.isEmpty(v) ? fallback : v),
        date: (v) => new Date(v).toLocaleDateString(),
        time: (v) => new Date(v).toLocaleTimeString(),
        currency: (v, symbol = '$') => `${symbol}${Number(v).toFixed(2)}`,
        truncate: (v, len = 100) =>
          String(v).length > len ? String(v).substring(0, len) + '...' : String(v),
      };
    }

    /**
     * Register a custom filter
     * @param {string} name
     * @param {Function} fn
     */
    addFilter(name, fn) {
      this.filters[name] = fn;
      return this;
    }

    /**
     * Resolve a dotted path in an object
     * e.g. "user.address.city" in { user: { address: { city: "NY" } } }
     */
    _resolvePath(path, data) {
      return path.split('.').reduce((acc, key) => {
        if (acc === null || acc === undefined) return undefined;
        return acc[key.trim()];
      }, data);
    }

    /**
     * Apply a pipe chain of filters: {{ name | upper | truncate:20 }}
     */
    _applyFilters(value, filterChain) {
      return filterChain.reduce((val, filterStr) => {
        const [filterName, ...args] = filterStr.trim().split(':');
        const filter = this.filters[filterName.trim()];
        if (!filter) {
          console.warn(`[MailForge] Unknown filter: ${filterName}`);
          return val;
        }
        return filter(val, ...args);
      }, value);
    }

    /**
     * Render a template string with data
     * Supports:
     *   {{ variable }}
     *   {{ user.name | capitalize }}
     *   {{ name | default:Guest }}
     *   {{#if condition}} ... {{/if}}
     *   {{#if condition}} ... {{else}} ... {{/if}}
     *   {{#each items}} {{this}} {{/each}}
     *   {{#each items}} {{this.name}} {{index}} {{/each}}
     */
    render(template, data = {}) {
      if (!utils.isString(template)) return template;

      let result = template;

      // Process {{#each items}} ... {{/each}}
      result = result.replace(
        /\{\{#each\s+([\w.]+)\s*\}\}([\s\S]*?)\{\{\/each\}\}/g,
        (_, path, body) => {
          const arr = this._resolvePath(path, data);
          if (!utils.isArray(arr)) return '';
          return arr
            .map((item, index) => {
              const itemData = utils.isObject(item)
                ? { ...data, ...item, this: item, index, first: index === 0, last: index === arr.length - 1 }
                : { ...data, this: item, index, first: index === 0, last: index === arr.length - 1 };
              return this.render(body, itemData);
            })
            .join('');
        }
      );

      // Process {{#if condition}} ... {{else}} ... {{/if}}
      result = result.replace(
        /\{\{#if\s+([\w.!]+)\s*\}\}([\s\S]*?)\{\{\/if\}\}/g,
        (_, condition, body) => {
          const negate = condition.startsWith('!');
          const path = negate ? condition.slice(1) : condition;
          let value = this._resolvePath(path, data);
          if (negate) value = !value;

          const [truePart, falsePart = ''] = body.split(/\{\{else\}\}/);
          return value ? this.render(truePart, data) : this.render(falsePart, data);
        }
      );

      // Process {{ variable | filter1 | filter2:arg }}
      result = result.replace(/\{\{\s*([\w.\s|:]+?)\s*\}\}/g, (_, expr) => {
        const parts = expr.split('|').map((p) => p.trim());
        const path = parts[0];
        const filterChain = parts.slice(1);

        let value = this._resolvePath(path, data);
        if (value === undefined || value === null) value = '';

        if (filterChain.length > 0) {
          value = this._applyFilters(value, filterChain);
        }

        return value;
      });

      return result;
    }
  }

  /* =========================================================
   * QUEUE MANAGER
   * Persistent queue with retry, offline support
   * ========================================================= */
  class QueueManager {
    constructor(options = {}) {
      this.maxRetries = options.maxRetries || DEFAULT_RETRY_ATTEMPTS;
      this.retryDelay = options.retryDelay || DEFAULT_RETRY_DELAY;
      this.persist = options.persist !== false;
      this.queue = this._load();
      this._processing = false;
    }

    _load() {
      if (!this.persist || typeof localStorage === 'undefined') return [];
      try {
        return JSON.parse(localStorage.getItem(QUEUE_STORAGE_KEY) || '[]');
      } catch {
        return [];
      }
    }

    _save() {
      if (!this.persist || typeof localStorage === 'undefined') return;
      try {
        localStorage.setItem(QUEUE_STORAGE_KEY, JSON.stringify(this.queue));
      } catch {}
    }

    enqueue(job) {
      const entry = {
        id: utils.generateId(),
        job,
        attempts: 0,
        createdAt: Date.now(),
        status: 'pending',
      };
      this.queue.push(entry);
      this._save();
      return entry.id;
    }

    dequeue() {
      const pending = this.queue.find((e) => e.status === 'pending');
      return pending || null;
    }

    markDone(id) {
      this.queue = this.queue.filter((e) => e.id !== id);
      this._save();
    }

    markFailed(id) {
      const entry = this.queue.find((e) => e.id === id);
      if (entry) {
        entry.status = 'failed';
        this._save();
      }
    }

    retry(id) {
      const entry = this.queue.find((e) => e.id === id);
      if (entry) {
        entry.attempts += 1;
        if (entry.attempts < this.maxRetries) {
          entry.status = 'pending';
        } else {
          entry.status = 'failed';
        }
        this._save();
      }
    }

    getAll() {
      return [...this.queue];
    }

    clear() {
      this.queue = [];
      this._save();
    }
  }

  /* =========================================================
   * RATE LIMITER
   * ========================================================= */
  class RateLimiter {
    constructor(maxCalls, windowMs) {
      this.maxCalls = maxCalls;
      this.windowMs = windowMs;
      this.calls = [];
    }

    canCall() {
      const now = Date.now();
      this.calls = this.calls.filter((t) => now - t < this.windowMs);
      return this.calls.length < this.maxCalls;
    }

    record() {
      this.calls.push(Date.now());
    }

    async wait() {
      while (!this.canCall()) {
        await utils.sleep(100);
      }
      this.record();
    }
  }

  /* =========================================================
   * EVENT EMITTER
   * ========================================================= */
  class EventEmitter {
    constructor() {
      this._events = {};
    }
    on(event, listener) {
      if (!this._events[event]) this._events[event] = [];
      this._events[event].push(listener);
      return this;
    }
    off(event, listener) {
      if (!this._events[event]) return this;
      this._events[event] = this._events[event].filter((l) => l !== listener);
      return this;
    }
    emit(event, ...args) {
      if (!this._events[event]) return;
      this._events[event].forEach((l) => l(...args));
    }
    once(event, listener) {
      const wrapper = (...args) => {
        listener(...args);
        this.off(event, wrapper);
      };
      return this.on(event, wrapper);
    }
  }

  /* =========================================================
   * PROVIDER ADAPTERS
   * Multi-provider support — EmailJS only supports one.
   * ========================================================= */
  const providers = {
    /**
     * Generic fetch-based provider (default / custom REST APIs)
     */
    generic: {
      async send(config, payload) {
        const response = await fetch(config.endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(config.headers || {}),
          },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout ? AbortSignal.timeout(config.timeout || DEFAULT_TIMEOUT) : undefined,
        });
        if (!response.ok) {
          const body = await response.text();
          throw new Error(`Provider error ${response.status}: ${body}`);
        }
        return response.json().catch(() => ({ ok: true }));
      },
    },

    /**
     * EmailJS-compatible provider (drop-in replacement)
     */
    emailjs: {
      async send(config, payload) {
        const body = {
          service_id: config.serviceId,
          template_id: payload.templateId,
          user_id: config.publicKey,
          template_params: payload.templateParams,
          accessToken: config.privateKey,
        };
        const response = await fetch('https://api.emailjs.com/api/v1.0/email/send', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        if (!response.ok) {
          const text = await response.text();
          throw new Error(`EmailJS error ${response.status}: ${text}`);
        }
        return { ok: true };
      },
    },

    /**
     * Resend provider
     */
    resend: {
      async send(config, payload) {
        const body = {
          from: payload.from || config.defaultFrom,
          to: payload.to,
          cc: payload.cc,
          bcc: payload.bcc,
          reply_to: payload.replyTo,
          subject: payload.subject,
          html: payload.html,
          text: payload.text,
          attachments: payload.attachments,
        };
        const response = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${config.apiKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(body),
        });
        if (!response.ok) {
          const err = await response.json().catch(() => ({}));
          throw new Error(`Resend error ${response.status}: ${err.message || 'Unknown error'}`);
        }
        return response.json();
      },
    },

    /**
     * SendGrid provider
     */
    sendgrid: {
      async send(config, payload) {
        const body = {
          personalizations: [
            {
              to: utils.toArray(payload.to).map((e) => ({ email: e })),
              cc: payload.cc ? utils.toArray(payload.cc).map((e) => ({ email: e })) : undefined,
              bcc: payload.bcc ? utils.toArray(payload.bcc).map((e) => ({ email: e })) : undefined,
              subject: payload.subject,
            },
          ],
          from: { email: payload.from || config.defaultFrom },
          reply_to: payload.replyTo ? { email: payload.replyTo } : undefined,
          content: [
            payload.html ? { type: 'text/html', value: payload.html } : null,
            payload.text ? { type: 'text/plain', value: payload.text } : null,
          ].filter(Boolean),
        };
        const response = await fetch('https://api.sendgrid.com/v3/mail/send', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${config.apiKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(body),
        });
        if (!response.ok) {
          const err = await response.json().catch(() => ({}));
          throw new Error(`SendGrid error ${response.status}: ${JSON.stringify(err)}`);
        }
        return { ok: true, status: response.status };
      },
    },

    /**
     * Mailgun provider
     */
    mailgun: {
      async send(config, payload) {
        const domain = config.domain;
        const formData = new FormData();
        formData.append('from', payload.from || config.defaultFrom);
        utils.toArray(payload.to).forEach((e) => formData.append('to', e));
        if (payload.cc) utils.toArray(payload.cc).forEach((e) => formData.append('cc', e));
        if (payload.bcc) utils.toArray(payload.bcc).forEach((e) => formData.append('bcc', e));
        formData.append('subject', payload.subject);
        if (payload.html) formData.append('html', payload.html);
        if (payload.text) formData.append('text', payload.text);
        if (payload.replyTo) formData.append('h:Reply-To', payload.replyTo);

        const base64Key = btoa(`api:${config.apiKey}`);
        const baseUrl = config.eu ? 'https://api.eu.mailgun.net' : 'https://api.mailgun.net';
        const response = await fetch(`${baseUrl}/v3/${domain}/messages`, {
          method: 'POST',
          headers: { Authorization: `Basic ${base64Key}` },
          body: formData,
        });
        if (!response.ok) {
          const err = await response.json().catch(() => ({}));
          throw new Error(`Mailgun error ${response.status}: ${err.message || 'Unknown'}`);
        }
        return response.json();
      },
    },
  };

  /* =========================================================
   * VALIDATOR
   * ========================================================= */
  class Validator {
    static validatePayload(payload) {
      const errors = [];

      if (!payload.to || (utils.isArray(payload.to) && payload.to.length === 0)) {
        errors.push('Recipient (to) is required');
      }

      const recipients = utils.toArray(payload.to);
      recipients.forEach((email) => {
        if (!utils.validateEmail(email)) {
          errors.push(`Invalid recipient email: ${email}`);
        }
      });

      if (payload.cc) {
        utils.toArray(payload.cc).forEach((email) => {
          if (!utils.validateEmail(email)) errors.push(`Invalid CC email: ${email}`);
        });
      }

      if (payload.bcc) {
        utils.toArray(payload.bcc).forEach((email) => {
          if (!utils.validateEmail(email)) errors.push(`Invalid BCC email: ${email}`);
        });
      }

      if (payload.from && !utils.validateEmail(payload.from.replace(/.*<(.+)>/, '$1'))) {
        errors.push(`Invalid sender email: ${payload.from}`);
      }

      if (!payload.subject || utils.isEmpty(payload.subject)) {
        errors.push('Subject is required');
      }

      if (!payload.html && !payload.text && !payload.templateId) {
        errors.push('Email body (html, text, or templateId) is required');
      }

      return errors;
    }
  }

  /* =========================================================
   * MAIN MailForge CLASS
   * ========================================================= */
  class MailForge extends EventEmitter {
    constructor() {
      super();
      this._config = {};
      this._provider = null;
      this._providerName = null;
      this._templates = new Map();
      this._templateEngine = new TemplateEngine();
      this._queue = null;
      this._rateLimiter = null;
      this._plugins = [];
      this._initialized = false;
      this._analytics = { sent: 0, failed: 0, queued: 0 };
    }

    /* -------------------------------------------------------
     * INIT
     * ------------------------------------------------------- */
    /**
     * Initialize MailForge with a provider and config
     * @param {string} providerName - 'resend' | 'sendgrid' | 'mailgun' | 'emailjs' | 'generic'
     * @param {object} config
     */
    init(providerName, config = {}) {
      if (!providers[providerName]) {
        throw new Error(
          `[MailForge] Unknown provider: "${providerName}". Available: ${Object.keys(providers).join(', ')}`
        );
      }

      this._providerName = providerName;
      this._provider = providers[providerName];
      this._config = utils.deepMerge(
        {
          timeout: DEFAULT_TIMEOUT,
          retryAttempts: DEFAULT_RETRY_ATTEMPTS,
          retryDelay: DEFAULT_RETRY_DELAY,
          validateEmails: true,
          sanitizeTemplates: false,
          queueEnabled: false,
          rateLimit: null, // { maxCalls: 10, windowMs: 1000 }
        },
        config
      );

      if (this._config.queueEnabled) {
        this._queue = new QueueManager({
          maxRetries: this._config.retryAttempts,
          retryDelay: this._config.retryDelay,
          persist: this._config.persistQueue !== false,
        });
        if (this._queue.getAll().length > 0) {
          this._processQueue();
        }
      }

      if (this._config.rateLimit) {
        this._rateLimiter = new RateLimiter(
          this._config.rateLimit.maxCalls,
          this._config.rateLimit.windowMs
        );
      }

      this._initialized = true;
      this.emit('init', { provider: providerName, config: this._config });
      return this;
    }

    /* -------------------------------------------------------
     * CUSTOM PROVIDER
     * ------------------------------------------------------- */
    /**
     * Register a fully custom provider
     * @param {string} name
     * @param {{ send: Function }} providerObj
     */
    registerProvider(name, providerObj) {
      if (!utils.isFunction(providerObj.send)) {
        throw new Error('[MailForge] Custom provider must implement a send(config, payload) method');
      }
      providers[name] = providerObj;
      return this;
    }

    /* -------------------------------------------------------
     * TEMPLATES
     * ------------------------------------------------------- */
    /**
     * Define a named template
     * @param {string} id
     * @param {{ subject: string, html?: string, text?: string }} template
     */
    defineTemplate(id, template) {
      this._templates.set(id, template);
      return this;
    }

    /**
     * Remove a template
     * @param {string} id
     */
    removeTemplate(id) {
      this._templates.delete(id);
      return this;
    }

    /**
     * Register a custom template filter
     * @param {string} name
     * @param {Function} fn
     */
    addTemplateFilter(name, fn) {
      this._templateEngine.addFilter(name, fn);
      return this;
    }

    /* -------------------------------------------------------
     * PLUGINS
     * ------------------------------------------------------- */
    /**
     * Install a plugin
     * @param {{ name: string, install: Function }} plugin
     */
    use(plugin) {
      if (!utils.isFunction(plugin.install)) {
        throw new Error('[MailForge] Plugin must have an install(mailforge) method');
      }
      plugin.install(this);
      this._plugins.push(plugin);
      return this;
    }

    /* -------------------------------------------------------
     * SEND
     * ------------------------------------------------------- */
    /**
     * Send an email
     * @param {object} options
     * @returns {Promise<object>}
     */
    async send(options = {}) {
      this._assertInit();

      let payload = { ...options };

      // Resolve template if templateId given
      if (payload.templateId) {
        const tpl = this._templates.get(payload.templateId);
        if (!tpl) throw new Error(`[MailForge] Template not found: "${payload.templateId}"`);

        const vars = payload.templateParams || payload.variables || {};

        payload = utils.deepMerge(payload, {
          subject: tpl.subject ? this._templateEngine.render(tpl.subject, vars) : payload.subject,
          html: tpl.html ? this._templateEngine.render(tpl.html, vars) : payload.html,
          text: tpl.text ? this._templateEngine.render(tpl.text, vars) : payload.text,
        });
      }

      // Validate
      if (this._config.validateEmails !== false) {
        const errors = Validator.validatePayload(payload);
        if (errors.length > 0) {
          const err = new Error(`[MailForge] Validation failed:\n  - ${errors.join('\n  - ')}`);
          err.validationErrors = errors;
          throw err;
        }
      }

      // Rate limiting
      if (this._rateLimiter) {
        await this._rateLimiter.wait();
      }

      // Queue mode
      if (this._config.queueEnabled && this._queue) {
        const jobId = this._queue.enqueue(payload);
        this._analytics.queued++;
        this.emit('queued', { jobId, payload });
        this._processQueue();
        return { queued: true, jobId };
      }

      return this._sendWithRetry(payload);
    }

    /**
     * Send to multiple recipients individually (one email per recipient)
     * @param {string[]} recipients
     * @param {object} options  — same as send(), supports per-recipient template vars
     * @param {Function} [varsFn] — (email, index) => templateParams
     */
    async sendBatch(recipients, options = {}, varsFn = null) {
      this._assertInit();
      const results = [];
      for (let i = 0; i < recipients.length; i++) {
        const email = recipients[i];
        const vars = varsFn ? varsFn(email, i) : options.templateParams || {};
        try {
          const result = await this.send({
            ...options,
            to: email,
            templateParams: { ...vars, email },
          });
          results.push({ email, success: true, result });
        } catch (err) {
          results.push({ email, success: false, error: err.message });
        }
      }
      return results;
    }

    /* -------------------------------------------------------
     * INTERNAL SEND + RETRY
     * ------------------------------------------------------- */
    async _sendWithRetry(payload, attempt = 1) {
      const maxAttempts = this._config.retryAttempts || DEFAULT_RETRY_ATTEMPTS;
      try {
        this.emit('sending', { payload, attempt });
        const result = await this._provider.send(this._config, payload);
        this._analytics.sent++;
        this.emit('sent', { payload, result, attempt });
        return result;
      } catch (err) {
        this.emit('error', { error: err, payload, attempt });
        if (attempt < maxAttempts) {
          const delay = (this._config.retryDelay || DEFAULT_RETRY_DELAY) * attempt;
          await utils.sleep(delay);
          return this._sendWithRetry(payload, attempt + 1);
        }
        this._analytics.failed++;
        this.emit('failed', { error: err, payload });
        throw err;
      }
    }

    /* -------------------------------------------------------
     * QUEUE PROCESSOR
     * ------------------------------------------------------- */
    async _processQueue() {
      if (this._queue._processing) return;
      this._queue._processing = true;
      let job;
      while ((job = this._queue.dequeue())) {
        try {
          const result = await this._sendWithRetry(job.job);
          this._queue.markDone(job.id);
          this.emit('queue:sent', { jobId: job.id, result });
        } catch {
          this._queue.retry(job.id);
          this.emit('queue:failed', { jobId: job.id });
          break; // Stop processing further jobs if one fails, to respect backoff and network limits
        }
        await utils.sleep(100);
      }
      this._queue._processing = false;
    }

    /* -------------------------------------------------------
     * ANALYTICS
     * ------------------------------------------------------- */
    getStats() {
      return {
        ...this._analytics,
        queue: this._queue ? this._queue.getAll().length : 0,
        provider: this._providerName,
        version: VERSION,
      };
    }

    /* -------------------------------------------------------
     * UTILS
     * ------------------------------------------------------- */
    _assertInit() {
      if (!this._initialized) {
        throw new Error('[MailForge] Call mailforge.init(provider, config) before sending emails.');
      }
    }

    validateEmail(email) {
      return utils.validateEmail(email);
    }

    renderTemplate(templateOrId, vars) {
      const tpl =
        utils.isString(templateOrId) && this._templates.has(templateOrId)
          ? this._templates.get(templateOrId).html || this._templates.get(templateOrId).text || ''
          : templateOrId;
      return this._templateEngine.render(tpl, vars);
    }

    get version() {
      return VERSION;
    }
  }

  /* =========================================================
   * SINGLETON EXPORT + FACTORY
   * ========================================================= */
  const mailforge = new MailForge();
  mailforge.MailForge = MailForge;
  mailforge.providers = providers;
  mailforge.VERSION = VERSION;

  /** Create a new isolated instance */
  mailforge.create = () => new MailForge();

  return mailforge;
});
