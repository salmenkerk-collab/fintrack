# Fintrack bank link

A small private server that lets Fintrack read ING and Revolut through [Enable Banking](https://enablebanking.com). It runs in your own Cloudflare account.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/salmenkerk-collab/fintrack/tree/main/bank-link)

Start in Fintrack, under **Import, ING and Revolut without files, Set up**. It walks through every step and makes the code Cloudflare asks for.

- Read only. There is no code here that can start a payment.
- Balances and bookings pass through and are never stored.
- The Enable Banking key and the list of linked accounts sit in one private storage object inside the EU.
- Every request needs your Fintrack code. Never put that code or the .pem file in GitHub.
