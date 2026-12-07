// Fichier: client/src/components/Login.test.jsx
// Description: Tests du formulaire de connexion. Le formulaire est rendu seul : aucune requête
// ne part, la soumission n'étant pas déclenchée.

import React from 'react'
import {render} from '@testing-library/react'
import Login from './Login'

test('renders no password recovery link', () => {
    const {container, queryByText} = render(<Login onLogin={() => {}} />)

    // The recovery by e-mail is gone from the server: no link leads to it.
    expect(queryByText(/mot de passe oublié/i)).toBeNull()
    expect(container.querySelector('a[href="/forgot-password"]')).toBeNull()
    expect(container.querySelectorAll('a')).toHaveLength(0)
})
