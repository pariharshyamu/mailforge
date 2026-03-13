# MailForge SDK v1.0.0

> A next-generation client-side email SDK — better than EmailJS in every way.

Zero dependencies. Multi-provider. Powerful templates. Queue & retry. Plugin system.

---

## Quick Start

```html
<script src="mailforge.js"></script>
<script>
  MailForge.init('resend', { apiKey: 're_your_key' });

  await MailForge.send({
    to: 'user@example.com',
    subject: 'Hello!',
    html: '<h1>Welcome!</h1>'
  });
</script>
```

---

## Providers

| Provider    | Key               |
|-------------|-------------------|
| Resend      | `'resend'`        |
| SendGrid    | `'sendgrid'`      |
| Mailgun     | `'mailgun'`       |
| EmailJS     | `'emailjs'`       |
| Generic     | `'generic'`       |
| Custom      | `registerProvider()`|

---

## Template Engine

```js
MailForge.defineTemplate('welcome', {
  subject: 'Hi {{ name | capitalize }}!',
  html: `
    {{#if isPremium}}★ Premium{{/if}}
    {{#each orders}}
      {{ this.item }} — {{ this.price | currency }}
    {{/each}}
  `
});

await MailForge.send({
  to: 'user@example.com',
  templateId: 'welcome',
  templateParams: { name: 'jane', isPremium: true, orders: [...] }
});
```

### Built-in Filters
`upper` · `lower` · `capitalize` · `trim` · `escape` · `json` · `date` · `time` · `currency` · `truncate` · `default`

---

## Events

```js
MailForge.on('sending', ({ payload }) => ...);
MailForge.on('sent',    ({ result })  => ...);
MailForge.on('failed',  ({ error })   => ...);
MailForge.on('queued',  ({ jobId })   => ...);
```

---

## License

MIT
