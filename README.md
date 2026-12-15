# CandyInvito Studio

CandyInvito Studio is a premium, modern wedding invitation platform and builder. It allows administrators, clients, and guests to interact with highly customized, animated, and responsive digital invitations.

## Overview
This platform provides:
- A sophisticated **Client Dashboard** for couples to manage their wedding details and RSVPs.
- A **Visual Canvas Editor** allowing clients to customize templates, colors, and content in real-time.
- An **Admin Panel** for the agency to review deployment requests and manage clients.
- Stunning **Guest Experiences** through performant, animated, and premium invitation templates.

## Tech Stack
- **Frontend**: React 19, Vite, Tailwind CSS v4, Radix UI, Framer Motion
- **Routing**: TanStack Router
- **Backend / Database**: Supabase (PostgreSQL, Auth, Storage)
- **Deployment**: Cloudflare Workers (Vite + TanStack Start + Nitro)

## Local Development
To run this project locally:

1. **Clone the repository:**
   `ash
   git clone https://github.com/Shivateja1322/candyinvito-studio-v2.git
   cd candyinvito-studio-v2
   `

2. **Install dependencies:**
   `ash
   npm install
   `

3. **Set up Environment Variables:**
   Copy `.env.example` to `.env` and replace the example values with your Supabase project URL and public anon/publishable key:
   `env
   VITE_SUPABASE_URL=your_supabase_url
   VITE_SUPABASE_ANON_KEY=your_supabase_anon_key
   `

4. **Start the development server:**
   `ash
   npm run dev
   `

## Production Deployment
Deploy the app to Cloudflare Workers. Configure the required build-time public variables and server runtime variables as described in [PRODUCTION_DEPLOYMENT_GUIDE.md](PRODUCTION_DEPLOYMENT_GUIDE.md).
